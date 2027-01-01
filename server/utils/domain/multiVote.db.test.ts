import { beforeAll, expect, it, vi } from "vitest";
import { describeDb, replaceFirstWord, useScratchData } from "../../testing/db";
import type { Actor } from "./actor";
import type { AssemblyRow } from "./assemblies";

/**
 * Check of the votes that decide several amendments at once (on a bloc,
 * between alternatives, and their reopening) against a real database, end
 * to end through the domain, in `pnpm test:db` (DB_TEST,
 * server/testing/db.ts). It seeds an AGO in session with three asociados in
 * a headcount (two in the room, one delegating: three votes, which every
 * count by show of hands fits), and a published document
 * with two amendments admitted and published and one validated but kept
 * private; it records votes on them, reopens them, and deletes it all.
 */
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));

describeDb("votes on several amendments, on the database", () => {
  const data = useScratchData();
  let assembly: AssemblyRow;
  let documentId = "";
  let user = { id: "", name: "" };

  /** The Mesa: every permission. */
  async function mesa(): Promise<Actor> {
    const { ALL_PERMISSION_KEYS } =
      await import("~~/shared/constants/permissions");
    return {
      user: { id: user.id, name: user.name, role: { name: "Admin" } },
      memberId: null,
      memberKind: null,
      isAdmin: true,
      impersonation: null,
      permissions: [...ALL_PERMISSION_KEYS],
      can: () => true,
    } as unknown as Actor;
  }

  beforeAll(async () => {
    assembly = await data.assembly({ status: "in_session" });
    user = await data.user({ name: "Mesa de prueba" });
    const [a1, a2, a3] = await data.members([
      { kind: "asociado" },
      { kind: "asociado" },
      { kind: "asociado" },
    ]);
    const { recordHeadcount } = await import("./headcounts");
    await recordHeadcount(await mesa(), assembly, {
      entries: [
        { memberId: a1!, mark: "present" },
        { memberId: a2!, mark: "present" },
        { memberId: a3!, mark: "delegated", delegateId: a1! },
      ],
      guests: [],
      note: null,
    });
    const document = await data.structuredDocument({
      assemblyId: assembly.id,
      proponentMemberId: a3!,
    });
    documentId = document.id;
    const paragraphs = document.blocks.filter(
      (block) => block.type === "paragraph",
    );
    for (const [index, stage] of (
      ["published", "published", "validated"] as const
    ).entries()) {
      await data.amendment({
        documentId,
        baseVersionId: document.baseVersionId,
        authors: [index === 1 ? a2! : a1!],
        ops: replaceFirstWord(paragraphs[index]!, `Cambio${index + 1}`),
        stage,
      });
    }
  });

  async function setup() {
    const { db } = await import("../../db");
    const schema = await import("../../db/schema");
    const { eq } = await import("drizzle-orm");
    const actor = await mesa();
    const { loadMilestones } = await import("./documents");
    const { loadAnswersOnValidation } = await import("./executiveMembers");
    const domain = await import("./amendments");
    const [row] = await db
      .select()
      .from(schema.documents)
      .where(eq(schema.documents.id, documentId));
    const document = { ...row!, coProponentMemberIds: [] };
    const ctx = domain.buildDocumentAmendmentContext(
      actor,
      assembly,
      document,
      await loadMilestones(db, assembly.id),
      await loadAnswersOnValidation(db, document),
    );
    const open = async () =>
      (
        await db
          .select({
            id: schema.amendments.id,
            kind: schema.amendments.kind,
            updatedAt: schema.amendments.updatedAt,
          })
          .from(schema.amendments)
          .where(eq(schema.amendments.documentId, document.id))
      ).filter((row) => row.kind !== "transactional");
    const fresh = async (ids: string[]) => {
      const dtos = await Promise.all(
        ids.map((id) => domain.amendmentDto(ctx, id)),
      );
      return dtos;
    };
    // Whether the assembly has a projection a vote can go on.
    const hasLiveState = async () =>
      (
        await db
          .select({ id: schema.liveState.assemblyId })
          .from(schema.liveState)
          .where(eq(schema.liveState.assemblyId, assembly.id))
      ).length > 0;
    return { ctx, domain, open, fresh, hasLiveState };
  }

  it(
    "decides a bloc, reopens it whole, and records each delegation",
    { timeout: 120_000 },
    async () => {
      const { ctx, domain, open, fresh, hasLiveState } = await setup();
      const all = await fresh((await open()).map((row) => row.id));
      const candidates = all
        .filter(
          (row) =>
            row.status === "submitted" &&
            row.admission === "admitted" &&
            row.publishedAt !== null &&
            row.kind !== "transactional",
        )
        .slice(0, 2);
      expect(candidates).toHaveLength(2);
      const items = candidates.map((row) => ({
        id: row.id,
        updatedAt: row.updatedAt,
      }));

      // One undecided but out of the debate (not admitted, or not
      // published) refuses the whole bloc with its reason.
      const outside = all.find(
        (row) =>
          row.status === "submitted" &&
          (row.admission !== "admitted" || row.publishedAt === null),
      );
      expect(outside).toBeDefined();
      if (outside) {
        await expect(
          domain.decideBlocVote(ctx, {
            items: [
              items[0]!,
              { id: outside.id, updatedAt: outside.updatedAt },
            ],
            vote: {
              method: "show_of_hands",
              inFavor: 2,
              against: 1,
              abstentions: 0,
            },
            project: false,
          }),
        ).rejects.toMatchObject({
          statusCode: 409,
          data: {
            reason:
              outside.admission !== "admitted"
                ? "amendments_not_admitted"
                : "amendments_not_published",
          },
        });
      }

      const carried = await domain.decideBlocVote(ctx, {
        items,
        vote: {
          method: "show_of_hands",
          inFavor: 2,
          against: 1,
          abstentions: 0,
        },
        project: false,
      });
      expect(carried.decision.kind).toBe("bloc");
      // Not asked to go on screen: the answer says it did not (CON-7).
      expect(carried.projected).toBe(false);
      expect(carried.decision.vote?.blocAmendmentIds?.sort()).toEqual(
        items.map((item) => item.id).sort(),
      );
      expect(carried.amendments.map((row) => row.status)).toEqual([
        "approved",
        "approved",
      ]);

      // Reopening one without saying so is refused; with it, both reopen.
      const [first] = await fresh([items[0]!.id]);
      const reopenCtx = {
        ...ctx,
        amendment: await loadLoaded(first!.id),
        isAuthor: false,
      };
      await expect(
        domain.applyAmendmentOutcome(reopenCtx, {
          action: "reopen",
          updatedAt: first!.updatedAt,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
      await domain.applyAmendmentOutcome(reopenCtx, {
        action: "reopen",
        wholeVote: true,
        updatedAt: first!.updatedAt,
      });
      expect(
        (await fresh(items.map((item) => item.id))).map((r) => r.status),
      ).toEqual(["submitted", "submitted"]);

      // A registered bloc vote: the counts come from the ballots.
      const { latestHeadcount, loadRollCallVoters } =
        await import("./headcounts");
      const { db } = await import("../../db");
      const count = await latestHeadcount(db, ctx.assembly.id);
      const voters = await loadRollCallVoters(db, count!.id);
      const ballots = voters.map((voter, index) => ({
        memberId: voter.memberId,
        choice: index % 3 === 0 ? ("against" as const) : ("in_favor" as const),
      }));
      const again = await fresh(items.map((item) => item.id));
      // Recorded from the console that controls the projection: it goes
      // on screen, and the answer says so (CON-7) when there is one.
      const registered = await domain.decideBlocVote(
        ctx,
        {
          items: again.map((row) => ({
            id: row.id,
            updatedAt: row.updatedAt,
          })),
          vote: {
            method: "roll_call",
            ballots,
            rollCallHeadcountId: count!.id,
          },
          project: true,
        },
        { controlsProjection: true },
      );
      expect(registered.projected).toBe(await hasLiveState());
      const vote = registered.decision.vote!;
      expect(vote.ballots).toHaveLength(voters.length);
      expect(vote.inFavor + vote.against).toBe(voters.length);
      expect(vote.against).toBe(
        ballots.filter((b) => b.choice === "against").length,
      );

      // Reopen them for the next check.
      const [one] = await fresh([items[0]!.id]);
      await domain.applyAmendmentOutcome(
        { ...ctx, amendment: await loadLoaded(one!.id), isAuthor: false },
        { action: "reopen", wholeVote: true, updatedAt: one!.updatedAt },
      );

      // Between alternatives, keeping the winner undecided.
      const open2 = await fresh(items.map((item) => item.id));
      const alternatives = await domain.decideAlternatives(ctx, {
        method: "show_of_hands",
        options: [
          {
            items: [{ id: open2[0]!.id, updatedAt: open2[0]!.updatedAt }],
            count: 2,
          },
          {
            items: [{ id: open2[1]!.id, updatedAt: open2[1]!.updatedAt }],
            count: 1,
          },
        ],
        abstentions: 0,
        winnerOutcome: "keep",
        project: false,
      });
      expect(alternatives.amendments.map((row) => row.status)).toEqual([
        "submitted",
        "rejected",
      ]);
      const [loser] = await fresh([open2[1]!.id]);
      await domain.applyAmendmentOutcome(
        { ...ctx, amendment: await loadLoaded(loser!.id), isAuthor: false },
        { action: "reopen", wholeVote: true, updatedAt: loser!.updatedAt },
      );
      expect((await fresh([open2[1]!.id]))[0]!.status).toBe("submitted");
    },
  );
});

async function loadLoaded(id: string) {
  const { findAmendmentsByIds } = await import("./amendments");
  const { db } = await import("../../db");
  const [row] = await findAmendmentsByIds(db, [id]);
  return {
    ...row!,
  } as unknown as Parameters<
    (typeof import("./amendments"))["applyAmendmentOutcome"]
  >[0]["amendment"];
}
