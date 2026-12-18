import { beforeAll, expect, it, vi } from "vitest";
import {
  describeDb,
  replaceFirstWord,
  scratchBlocks,
  useScratchData,
} from "../../testing/db";
import type { Block } from "~~/shared/types/content";
import type { Actor } from "./actor";
import type { AssemblyRow } from "./assemblies";
import type { PresentedDocumentRow } from "./documents";

/**
 * Check of what replaces and what closes amendments with transactionals
 * against a real database, end to end through the domain (MAN-3), in
 * `pnpm test:db` (DB_TEST, server/testing/db.ts):
 *
 * - substitution (replaceSources): a transactional the Mesa proposes waits
 *   for the main authors of what it groups; the last acceptance makes its
 *   sources `transacted` and lapses the other transactional over a shared
 *   source (`sources_transacted`), each with its event;
 * - closure (closeDependents, closeTransactionalsOver): deciding one of the
 *   sources of a pending transactional withdraws it (`sources_closed`, with
 *   the source and the status it took), reopening that source brings it
 *   back (`source_reopened`), and a rejection by a party closes it too.
 *
 * It seeds an AGO in session, three asociados with an account each, the
 * Mesa's account and a published amendable positioning with amendments
 * written straight to the table (validated, admitted and published), and
 * deletes them at the end.
 */
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));

describeDb("replacing and closing amendments with transactionals", () => {
  const data = useScratchData();
  let assembly: AssemblyRow;
  let mesa: Actor;
  /** The asociados (each the main author of its amendments) and their actors. */
  let memberIds: string[] = [];
  let memberActors: Actor[] = [];
  let documentId = "";
  let baseVersionId = "";
  let blocks: Block[] = [];

  beforeAll(async () => {
    const { ALL_PERMISSION_KEYS } =
      await import("~~/shared/constants/permissions");
    assembly = await data.assembly({ status: "in_session" });
    memberIds = await data.members([
      { kind: "asociado" },
      { kind: "asociado" },
      { kind: "asociado" },
    ]);
    const mesaUser = await data.user({ name: "Mesa de prueba" });
    mesa = {
      user: { id: mesaUser.id, name: mesaUser.name, role: { name: "Admin" } },
      memberId: null,
      memberKind: null,
      isAdmin: true,
      impersonation: null,
      permissions: [...ALL_PERMISSION_KEYS],
      can: () => true,
    } as unknown as Actor;
    memberActors = [];
    for (const memberId of memberIds) {
      const user = await data.user({ memberId });
      memberActors.push({
        user: { id: user.id, name: user.name, role: { name: "Asociado" } },
        memberId,
        memberKind: "asociado",
        isAdmin: false,
        impersonation: null,
        permissions: [],
        can: () => false,
      } as unknown as Actor);
    }
    const document = await data.structuredDocument({
      assemblyId: assembly.id,
      blocks: scratchBlocks(`tx${data.next().toLowerCase()}`, 6),
    });
    documentId = document.id;
    baseVersionId = document.baseVersionId;
    blocks = document.blocks;
  });

  /** The paragraphs of the text, one per amendment. */
  const paragraph = (index: number) =>
    blocks.filter((block) => block.type === "paragraph")[index]!;

  /** A published amendment by the n-th asociado on the n-th paragraph. */
  const seedAmendment = (author: number, at: number) =>
    data.amendment({
      documentId,
      baseVersionId,
      authors: [memberIds[author]!],
      ops: replaceFirstWord(paragraph(at), `Cambio${at}`),
    });

  async function contextFor(actor: Actor) {
    const { db } = await import("../../db");
    const schema = await import("../../db/schema");
    const { eq } = await import("drizzle-orm");
    const { loadMilestones } = await import("./documents");
    const { loadAnswersOnValidation } = await import("./executiveMembers");
    const domain = await import("./amendments");
    const [row] = await db
      .select()
      .from(schema.documents)
      .where(eq(schema.documents.id, documentId));
    const document: PresentedDocumentRow = {
      ...row!,
      coProponentMemberIds: [],
    };
    return domain.buildDocumentAmendmentContext(
      actor,
      assembly,
      document,
      await loadMilestones(db, assembly.id),
      await loadAnswersOnValidation(db, document),
    );
  }

  async function amendmentContextFor(actor: Actor, id: string) {
    const domain = await import("./amendments");
    const [amendment] = await domain.findAmendmentsByIds(
      (await import("../../db")).db,
      [id],
    );
    return {
      ...(await contextFor(actor)),
      amendment: amendment!,
      isAuthor: false,
    };
  }

  async function statuses(ids: string[]) {
    const domain = await import("./amendments");
    const rows = await domain.findAmendmentsByIds(
      (await import("../../db")).db,
      ids,
    );
    return Object.fromEntries(
      ids.map((id) => [id, rows.find((row) => row.id === id)!.status]),
    );
  }

  /** The events of `type` on an amendment, oldest first. */
  async function eventsOf(entityId: string, type: string) {
    const { db } = await import("../../db");
    const schema = await import("../../db/schema");
    const { and, asc, eq } = await import("drizzle-orm");
    return db
      .select({ payload: schema.events.payload })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.assemblyId, assembly.id),
          eq(schema.events.entityType, "amendment"),
          eq(schema.events.entityId, entityId),
          eq(schema.events.type, type),
        ),
      )
      .orderBy(asc(schema.events.createdAt));
  }

  /** The Mesa proposes a transactional over `sourceIds`, on the paragraph `at`. */
  async function propose(sourceIds: string[], at: number) {
    const domain = await import("./amendments");
    const dto = await domain.createTransactionalAmendment(
      await contextFor(mesa),
      {
        sourceIds,
        ops: replaceFirstWord(paragraph(at), `Transaccional${at}`),
        justification: "Acuerdo en la sala",
      },
    );
    return dto.id;
  }

  /** The n-th asociado answers the transactional. */
  async function answer(
    author: number,
    id: string,
    decision: "accepted" | "rejected",
  ) {
    const domain = await import("./amendments");
    return domain.recordAmendmentAcceptance(
      await amendmentContextFor(memberActors[author]!, id),
      { decision },
    );
  }

  it("replaces the sources once every main author accepts, and lapses a rival", async () => {
    const a = await seedAmendment(0, 0);
    const b = await seedAmendment(1, 1);
    const c = await seedAmendment(2, 2);
    // A rival over B and C, then the one that goes through, over A and B.
    const rival = await propose([b, c], 3);
    const winner = await propose([a, b], 0);
    // Proposed by the Mesa: validated and published, waiting for the main
    // authors of what it groups; nothing replaced yet.
    expect(await statuses([a, b, c, rival, winner])).toEqual({
      [a]: "submitted",
      [b]: "submitted",
      [c]: "submitted",
      [rival]: "submitted",
      [winner]: "submitted",
    });

    await answer(0, winner, "accepted");
    expect((await statuses([a, b]))[a]).toBe("submitted");
    // The last party accepts: it replaces A and B, and the rival, over B,
    // can no longer go through.
    await answer(1, winner, "accepted");
    expect(await statuses([a, b, c, rival, winner])).toEqual({
      [a]: "transacted",
      [b]: "transacted",
      [c]: "submitted",
      [rival]: "lapsed",
      [winner]: "submitted",
    });
    for (const source of [a, b]) {
      expect(await eventsOf(source, "amendment_transacted")).toEqual([
        {
          payload: expect.objectContaining({ transactionalId: winner }),
        },
      ]);
    }
    expect(await eventsOf(rival, "amendment_lapsed")).toEqual([
      {
        payload: expect.objectContaining({
          reason: "sources_transacted",
          transactionalId: winner,
        }),
      },
    ]);
    // C, the rival's other source, carries on with nothing over it.
    expect(await eventsOf(c, "amendment_transacted")).toEqual([]);

    // Debated and approved, the transactional leaves its sources replaced.
    const domain = await import("./amendments");
    const ctx = await amendmentContextFor(mesa, winner);
    await domain.applyAmendmentOutcome(ctx, {
      action: "approve",
      method: "assent",
      updatedAt: ctx.amendment.updatedAt.toISOString(),
    });
    expect(await statuses([a, b, winner])).toEqual({
      [a]: "transacted",
      [b]: "transacted",
      [winner]: "approved",
    });
  });

  it("closes a pending transactional when a source is decided, and brings it back on reopening", async () => {
    const domain = await import("./amendments");
    const d = await seedAmendment(0, 3);
    const e = await seedAmendment(1, 4);
    const pending = await propose([d, e], 3);

    // The Mesa approves D by assent: the transactional over it is withdrawn,
    // saying which source closed it and how.
    const approving = await amendmentContextFor(mesa, d);
    await domain.applyAmendmentOutcome(approving, {
      action: "approve",
      method: "assent",
      updatedAt: approving.amendment.updatedAt.toISOString(),
    });
    expect(await statuses([d, e, pending])).toEqual({
      [d]: "approved",
      [e]: "submitted",
      [pending]: "withdrawn",
    });
    const [closed] = await eventsOf(pending, "amendment_withdrawn");
    expect(closed?.payload).toMatchObject({
      by: "sources_closed",
      sourceId: d,
      sourceStatus: "approved",
    });

    // Reopened, D brings the transactional back, pending again.
    const reopening = await amendmentContextFor(mesa, d);
    await domain.applyAmendmentOutcome(reopening, {
      action: "reopen",
      updatedAt: reopening.amendment.updatedAt.toISOString(),
    });
    expect(await statuses([d, e, pending])).toEqual({
      [d]: "submitted",
      [e]: "submitted",
      [pending]: "submitted",
    });
    expect(await eventsOf(pending, "amendment_reopened")).toEqual([
      {
        payload: expect.objectContaining({
          previousStatus: "withdrawn",
          reason: "source_reopened",
          sourceId: d,
        }),
      },
    ]);

    // Withdrawn by the Mesa, E closes it again.
    const withdrawing = await amendmentContextFor(mesa, e);
    await domain.applyAmendmentOutcome(withdrawing, {
      action: "withdraw",
      updatedAt: withdrawing.amendment.updatedAt.toISOString(),
    });
    expect(await statuses([d, e, pending])).toEqual({
      [d]: "submitted",
      [e]: "withdrawn",
      [pending]: "withdrawn",
    });
    const withdrawals = await eventsOf(pending, "amendment_withdrawn");
    expect(withdrawals.at(-1)?.payload).toMatchObject({
      by: "sources_closed",
      sourceId: e,
      sourceStatus: "withdrawn",
    });
  });

  it("closes a transactional a party rejects, leaving its sources open", async () => {
    const f = await seedAmendment(0, 5);
    const g = await seedAmendment(2, 5);
    const rejected = await propose([f, g], 5);
    await answer(2, rejected, "rejected");
    expect(await statuses([f, g, rejected])).toEqual({
      [f]: "submitted",
      [g]: "submitted",
      [rejected]: "withdrawn",
    });
    expect(await eventsOf(rejected, "amendment_withdrawn")).toEqual([
      {
        payload: expect.objectContaining({
          by: "author_rejection",
          memberId: memberIds[2],
        }),
      },
    ]);
    // Closed, it takes no more answers.
    await expect(answer(0, rejected, "accepted")).rejects.toMatchObject({
      statusCode: 409,
    });
  });
});
