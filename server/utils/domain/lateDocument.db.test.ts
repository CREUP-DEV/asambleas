import { beforeAll, expect, it, vi } from "vitest";
import { describeDb, useScratchData } from "../../testing/db";
import type { Actor } from "./actor";
import type { AssemblyRow } from "./assemblies";

/**
 * The assembly's decision on treating a late document (owner's decision of
 * 2026-12-16; lateDocumentAdmission.ts) against a real database, end to end
 * through the domain, in `pnpm test:db` (DB_TEST, server/testing/db.ts).
 *
 * It seeds an AGO in session whose `documents_close` and `reports_close`
 * have passed, with one document sent before them, one sent after them and
 * a report sent after them. The first and the report answer 409
 * `document_not_late` and are voted with no decision. On the second: the
 * final vote waits while undecided (`document_late_undecided`); «No
 * tratarlo» by the Mesa holds it back too and reads in its summary; asking for it again answers
 * `document_late_decided`; a vote to treat it that does not pass keeps it
 * untreated; «Tratarlo» by the Mesa lets the final vote through. Each step
 * leaves its decision row, naming the document, and its document event.
 * Then (2026-12-17): a document presented on time and presented again late
 * after a correction, and an expected one sent before its later `dueAt`,
 * read on time (badge, document, final vote); a late candidacy keeps its
 * badge and answers 409 `document_late_not_voted`.
 */
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));

describeDb("the decision on a late document, on the database", () => {
  const data = useScratchData();
  let assembly: AssemblyRow;
  let user = { id: "", name: "" };
  let onTimeId = "";
  let lateId = "";
  let reportId = "";
  let correctedId = "";
  let expectedId = "";
  let candidacyId = "";

  beforeAll(async () => {
    const { db } = await import("../../db");
    const schema = await import("../../db/schema");
    const { inArray } = await import("drizzle-orm");
    assembly = await data.assembly({ status: "in_session" });
    user = await data.user({ name: "Mesa de prueba" });
    const [author] = await data.members([{ kind: "asociado" }]);
    await db.insert(schema.assemblyMilestones).values(
      (["documents_close", "reports_close", "candidacies_close"] as const).map(
        (key) => ({
          assemblyId: assembly.id,
          key,
          at: new Date("2099-11-10T21:59:59Z"),
        }),
      ),
    );
    onTimeId = (
      await data.structuredDocument({
        assemblyId: assembly.id,
        proponentMemberId: author,
      })
    ).id;
    lateId = (
      await data.structuredDocument({
        assemblyId: assembly.id,
        proponentMemberId: author,
      })
    ).id;
    await db
      .update(schema.documents)
      .set({ submittedAt: new Date("2099-11-01T10:00:00Z") })
      .where(inArray(schema.documents.id, [onTimeId]));
    reportId = (
      await data.structuredDocument({
        assemblyId: assembly.id,
        proponentMemberId: author,
        kind: "report",
      })
    ).id;
    await db
      .update(schema.documents)
      .set({ submittedAt: new Date("2099-11-15T10:00:00Z") })
      .where(inArray(schema.documents.id, [lateId, reportId]));

    // Presented on time, sent back for a correction and presented again
    // after the deadline (2026-12-17): its first presentation counts.
    const seed = async () =>
      (
        await data.structuredDocument({
          assemblyId: assembly.id,
          proponentMemberId: author,
        })
      ).id;
    correctedId = await seed();
    await db.insert(schema.events).values({
      assemblyId: assembly.id,
      entityType: "document",
      entityId: correctedId,
      type: "document_submitted",
      payload: { submittedAt: "2099-11-01T10:00:00.000Z" },
      createdAt: new Date("2099-11-01T10:00:00Z"),
    });
    // Expected by the Secretaría until after documents_close.
    expectedId = await seed();
    // A candidacy, not voted by itself, sent after candidacies_close.
    candidacyId = await seed();
    await db
      .update(schema.documents)
      .set({ submittedAt: new Date("2099-11-15T10:00:00Z") })
      .where(inArray(schema.documents.id, [correctedId, candidacyId]));
    await db
      .update(schema.documents)
      .set({
        submittedAt: new Date("2099-11-15T10:00:00Z"),
        dueAt: new Date("2099-11-20T21:59:59Z"),
      })
      .where(inArray(schema.documents.id, [expectedId]));
    await db
      .update(schema.documents)
      .set({ kind: "candidacy", voted: false })
      .where(inArray(schema.documents.id, [candidacyId]));
  });

  it(
    "records each decision, the latest in force, and holds the final vote back while untreated",
    { timeout: 120_000 },
    async () => {
      const { db } = await import("../../db");
      const schema = await import("../../db/schema");
      const { and, eq, sql } = await import("drizzle-orm");
      const { ALL_PERMISSION_KEYS } =
        await import("~~/shared/constants/permissions");
      const documents = await import("./documents");
      const { decideLateDocument } = await import("./lateDocumentAdmission");
      const { loadLateDocumentDecisions } =
        await import("./lateDocumentDecisions");

      const admin = {
        user: { id: user.id, name: user.name, role: { name: "Admin" } },
        memberId: null,
        memberKind: null,
        isAdmin: true,
        permissions: [...ALL_PERMISSION_KEYS],
        can: () => true,
      } as unknown as Actor;
      const ctx = async (id: string) => {
        const [row] = await db
          .select()
          .from(schema.documents)
          .where(eq(schema.documents.id, id));
        return {
          actor: admin,
          assembly,
          document: { ...row!, coProponentMemberIds: [] },
        };
      };
      const inForce = async () =>
        (await loadLateDocumentDecisions(db, [assembly.id], [lateId])).get(
          lateId,
        );
      const summary = async () =>
        (await documents.loadDocumentSummaries(assembly, admin)).find(
          (document) => document.id === lateId,
        );
      const finalVote = async (id = lateId) =>
        documents.recordFinalVote(await ctx(id), {
          vote: { method: "assent" },
          project: false,
          allowPendingPassages: true,
        } as never);

      // Sent before the deadline, or a late report: nothing to decide, and
      // the final vote goes through.
      for (const id of [onTimeId, reportId]) {
        await expect(
          decideLateDocument(await ctx(id), {
            decision: "not_treated",
            method: "mesa",
          }),
        ).rejects.toMatchObject({
          statusCode: 409,
          data: { reason: "document_not_late" },
        });
        await finalVote(id);
        expect((await ctx(id)).document.finalVoteId).not.toBeNull();
      }
      const before = await summary();
      expect(before?.late).toBe(true);
      expect(before?.lateDecision).toBeNull();
      // Undecided: the final vote waits for «Tratarlo».
      await expect(finalVote()).rejects.toMatchObject({
        statusCode: 409,
        data: { reason: "document_late_undecided" },
      });

      // «No tratarlo»: the final vote waits, and asking again is refused.
      const refused = await decideLateDocument(await ctx(lateId), {
        decision: "not_treated",
        method: "mesa",
        note: "Llegó tras el cierre",
      });
      expect(refused.outcome).toBe("not_treated");
      expect(refused.decision.kind).toBe("inadmission_document");
      expect(refused.decision.subjectIds).toEqual([lateId]);
      expect(await inForce()).toBe("not_treated");
      expect((await summary())?.lateDecision).toBe("not_treated");
      await expect(finalVote()).rejects.toMatchObject({
        statusCode: 409,
        data: { reason: "document_not_treated" },
      });
      await expect(
        decideLateDocument(await ctx(lateId), {
          decision: "not_treated",
          method: "assent",
        }),
      ).rejects.toMatchObject({
        statusCode: 409,
        data: { reason: "document_late_decided" },
      });

      // A vote to treat it that does not pass: still not treated.
      const voted = await decideLateDocument(await ctx(lateId), {
        decision: "treated",
        method: "vote",
        vote: {
          method: "show_of_hands",
          inFavor: 1,
          against: 3,
          abstentions: 0,
        },
      });
      expect(voted.decision.kind).toBe("admit_late_document");
      expect(voted.decision.vote?.result).toBe("rejected");
      expect(voted.outcome).toBe("not_treated");
      expect(voted.projected).toBe(false);
      expect(await inForce()).toBe("not_treated");

      // «Tratarlo» by the Mesa: the final vote goes through.
      const treated = await decideLateDocument(await ctx(lateId), {
        decision: "treated",
        method: "mesa",
      });
      expect(treated.outcome).toBe("treated");
      expect(await inForce()).toBe("treated");
      expect((await summary())?.lateDecision).toBe("treated");
      await finalVote();
      expect((await ctx(lateId)).document.finalVoteId).not.toBeNull();
      // Voted: nothing left to decide on it.
      await expect(
        decideLateDocument(await ctx(lateId), {
          decision: "not_treated",
          method: "mesa",
        }),
      ).rejects.toMatchObject({
        statusCode: 409,
        data: { reason: "document_voted" },
      });

      // Each decision kept, naming the document, with its document event.
      const rows = await db
        .select({ kind: schema.decisions.kind })
        .from(schema.decisions)
        .where(
          and(
            eq(schema.decisions.assemblyId, assembly.id),
            sql`${schema.decisions.subjectIds} @> ${JSON.stringify([lateId])}::jsonb`,
          ),
        );
      expect(rows.map((row) => row.kind).sort()).toEqual([
        "admit_late_document",
        "admit_late_document",
        "inadmission_document",
      ]);
      const events = await db
        .select({ type: schema.events.type })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.assemblyId, assembly.id),
            eq(schema.events.entityType, "document"),
            eq(schema.events.entityId, lateId),
            sql`${schema.events.type} like 'document_late_%'`,
          ),
        );
      expect(events.map((row) => row.type).sort()).toEqual([
        "document_late_not_treated",
        "document_late_not_treated",
        "document_late_treated",
      ]);
    },
  );
  it(
    "reads a corrected or expected document on time, and decides nothing on one not voted",
    { timeout: 120_000 },
    async () => {
      const { db } = await import("../../db");
      const schema = await import("../../db/schema");
      const { eq } = await import("drizzle-orm");
      const { ALL_PERMISSION_KEYS } =
        await import("~~/shared/constants/permissions");
      const documents = await import("./documents");
      const { decideLateDocument } = await import("./lateDocumentAdmission");

      const admin = {
        user: { id: user.id, name: user.name, role: { name: "Admin" } },
        memberId: null,
        memberKind: null,
        isAdmin: true,
        permissions: [...ALL_PERMISSION_KEYS],
        can: () => true,
      } as unknown as Actor;
      const ctx = async (id: string) => {
        const [row] = await db
          .select()
          .from(schema.documents)
          .where(eq(schema.documents.id, id));
        return {
          actor: admin,
          assembly,
          document: { ...row!, coProponentMemberIds: [] },
        };
      };
      const summaries = await documents.loadDocumentSummaries(assembly, admin);
      const lateOf = (id: string) =>
        summaries.find((document) => document.id === id)?.late;

      // On time by its first presentation, or by its internal deadline:
      // no badge, nothing to decide, and the final vote goes through.
      for (const id of [correctedId, expectedId]) {
        expect(lateOf(id)).toBe(false);
        const dto = await documents.loadDocumentDto(db, assembly, id, admin);
        expect(dto.late).toBe(false);
        await expect(
          decideLateDocument(await ctx(id), {
            decision: "treated",
            method: "mesa",
          }),
        ).rejects.toMatchObject({
          statusCode: 409,
          data: { reason: "document_not_late" },
        });
        await documents.recordFinalVote(await ctx(id), {
          vote: { method: "assent" },
          project: false,
          allowPendingPassages: true,
        } as never);
        expect((await ctx(id)).document.finalVoteId).not.toBeNull();
      }

      // A late candidacy keeps its badge; the decision is not offered.
      expect(lateOf(candidacyId)).toBe(true);
      expect(
        summaries.find((document) => document.id === candidacyId)?.lateDecision,
      ).toBeNull();
      await expect(
        decideLateDocument(await ctx(candidacyId), {
          decision: "not_treated",
          method: "mesa",
        }),
      ).rejects.toMatchObject({
        statusCode: 409,
        data: { reason: "document_late_not_voted" },
      });
    },
  );
});
