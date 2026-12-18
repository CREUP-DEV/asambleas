import { beforeAll, expect, it, vi } from "vitest";
import { describeDb, replaceFirstWord, useScratchData } from "../../testing/db";
import type { Actor } from "./actor";
import type { AssemblyRow } from "./assemblies";

/**
 * Check of the final vote's gate and of the lapse of the amendments nobody
 * validated (user's decision of 2026-12-09) against a real database, end to
 * end through the domain, in `pnpm test:db` (DB_TEST, server/testing/db.ts).
 *
 * It seeds an AGO in session with two published documents put to a vote.
 * In the first an amendment published and undecided holds the vote back
 * (finalVoteGate `blocking`): the test checks the refusal and that nothing
 * changes. In the second every amendment is decided but one presented and
 * not validated yet: it records the final vote by assent, leaving any
 * passage pending conciliation, checks that exactly that one lapsed, annuls
 * the vote and checks that it is presented again, pending validation.
 */
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));

describeDb("the final vote's gate and its lapses, on the database", () => {
  const data = useScratchData();
  let assembly: AssemblyRow;
  let user = { id: "", name: "" };
  let blockedId = "";
  let lapsingId = "";

  beforeAll(async () => {
    assembly = await data.assembly({ status: "in_session" });
    user = await data.user({ name: "Mesa de prueba" });
    const [author] = await data.members([{ kind: "asociado" }]);
    const seed = async (
      amendments: {
        stage: "submitted" | "validated" | "published";
        status?: "submitted" | "approved" | "rejected";
      }[],
    ) => {
      const document = await data.structuredDocument({
        assemblyId: assembly.id,
        proponentMemberId: author,
      });
      const paragraphs = document.blocks.filter(
        (block) => block.type === "paragraph",
      );
      for (const [index, amendment] of amendments.entries()) {
        await data.amendment({
          documentId: document.id,
          baseVersionId: document.baseVersionId,
          authors: [author!],
          ops: replaceFirstWord(paragraphs[index]!, `Cambio${index + 1}`),
          ...amendment,
        });
      }
      return document.id;
    };
    // One published and undecided, one presented: the vote is held back.
    blockedId = await seed([{ stage: "published" }, { stage: "submitted" }]);
    // One approved, one rejected, one presented and never validated.
    lapsingId = await seed([
      { stage: "published", status: "approved" },
      { stage: "published", status: "rejected" },
      { stage: "submitted" },
    ]);
  });

  async function check(documentId: string, blocked: boolean) {
    const { db } = await import("../../db");
    const schema = await import("../../db/schema");
    const { and, eq, sql } = await import("drizzle-orm");
    const { ALL_PERMISSION_KEYS } =
      await import("~~/shared/constants/permissions");
    const { FINAL_VOTE_AMENDMENTS_OPEN_REASON } =
      await import("~~/shared/constants/errorReasons");
    const {
      FINAL_VOTE_ANNULLED_REASON,
      FINAL_VOTE_LAPSE_REASON,
      finalVoteGate,
    } = await import("~~/shared/utils/finalVoteGate");
    const documents = await import("./documents");

    const admin = {
      user: { id: user.id, name: user.name, role: { name: "Admin" } },
      memberId: null,
      memberKind: null,
      isAdmin: true,
      permissions: [...ALL_PERMISSION_KEYS],
      can: () => true,
    } as unknown as Actor;
    const found = { id: documentId };
    const ctx = async () => {
      const [row] = await db
        .select()
        .from(schema.documents)
        .where(eq(schema.documents.id, found.id));
      return {
        actor: admin,
        assembly,
        document: { ...row!, coProponentMemberIds: [] },
      };
    };
    const amendmentRows = () =>
      db
        .select({
          id: schema.amendments.id,
          status: schema.amendments.status,
          validatedAt: schema.amendments.validatedAt,
          publishedAt: schema.amendments.publishedAt,
          decidedAt: schema.amendments.decidedAt,
        })
        .from(schema.amendments)
        .where(eq(schema.amendments.documentId, found.id));
    /** The amendments with an event of `type` carrying `reason` and `voteId`. */
    const eventIds = async (type: string, reason: string, voteId: string) =>
      (
        await db
          .select({ entityId: schema.events.entityId })
          .from(schema.events)
          .where(
            and(
              eq(schema.events.assemblyId, assembly.id),
              eq(schema.events.type, type),
              eq(schema.events.entityType, "amendment"),
              sql`${schema.events.payload}->>'reason' = ${reason}`,
              sql`${schema.events.payload}->>'voteId' = ${voteId}`,
            ),
          )
      )
        .map((row) => row.entityId)
        .sort();

    const before = await ctx();
    expect(before.document.finalVoteId).toBeNull();
    const original = await amendmentRows();
    const statusOf = (rows: typeof original) =>
      new Map(rows.map((row) => [row.id, row.status]));
    const gate = finalVoteGate(
      original.map((row) => ({
        id: row.id,
        status: row.status,
        validated: row.validatedAt !== null,
        published: row.publishedAt !== null,
      })),
    );
    const body = {
      vote: { method: "assent" as const },
      project: false,
      allowPendingPassages: true,
    };

    expect(gate.blocking.length > 0).toBe(blocked);
    // Each document has one amendment presented and never validated.
    expect(gate.lapsing).toHaveLength(1);
    if (gate.blocking.length > 0) {
      // Refused, saying which and why; nothing recorded, nothing lapsed.
      await expect(
        documents.recordFinalVote(await ctx(), body),
      ).rejects.toMatchObject({
        statusCode: 409,
        data: {
          reason: FINAL_VOTE_AMENDMENTS_OPEN_REASON,
          blocking: expect.arrayContaining(
            gate.blocking.map((entry) => expect.objectContaining(entry)),
          ),
        },
      });
      expect((await ctx()).document.finalVoteId).toBeNull();
      expect(statusOf(await amendmentRows())).toEqual(statusOf(original));
      return;
    }

    const recorded = await documents.recordFinalVote(await ctx(), body);
    // `project: false`: recorded, and said not to be on screen (CON-7).
    expect(recorded.projected).toBe(false);
    const voted = await ctx();
    const voteId = voted.document.finalVoteId;
    expect(voteId).not.toBeNull();

    // Exactly those presented and never validated lapsed, each with its
    // event; nothing else changed.
    const lapsing = new Set(gate.lapsing);
    const afterVote = await amendmentRows();
    for (const row of afterVote) {
      const was = original.find((entry) => entry.id === row.id)!;
      expect(row.status).toBe(lapsing.has(row.id) ? "lapsed" : was.status);
      expect(row.validatedAt).toEqual(was.validatedAt);
    }
    expect(
      await eventIds("amendment_lapsed", FINAL_VOTE_LAPSE_REASON, voteId!),
    ).toEqual([...gate.lapsing].sort());

    // Annulled: those are presented again, pending validation, and
    // everything else stays as the vote left it.
    await documents.voidFinalVote(voted, {
      updatedAt: voted.document.updatedAt.toISOString(),
      note: null,
    });
    expect((await ctx()).document.finalVoteId).toBeNull();
    const afterAnnul = await amendmentRows();
    expect(statusOf(afterAnnul)).toEqual(statusOf(original));
    for (const row of afterAnnul) {
      if (!lapsing.has(row.id)) continue;
      expect(row.validatedAt).toBeNull();
      expect(row.decidedAt).toBeNull();
    }
    expect(
      await eventIds("amendment_reopened", FINAL_VOTE_ANNULLED_REASON, voteId!),
    ).toEqual([...gate.lapsing].sort());
  }

  it("refuses what blocks and changes nothing", { timeout: 120_000 }, () =>
    check(blockedId, true),
  );

  it(
    "lapses what nobody validated and brings it back on annulment",
    { timeout: 120_000 },
    () => check(lapsingId, false),
  );
});
