import { afterAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "./actor";

/**
 * Opt-in check of the final vote's gate and of the lapse of the amendments
 * nobody validated (user's decision of 2026-12-09) against a real database,
 * end to end through the domain:
 *
 *   FINALVOTE_DB_TEST=1 FINALVOTE_ASSEMBLY=80-ago FINALVOTE_DOCUMENT=<slug> \
 *     pnpm exec vitest run server/utils/domain/finalVote.db.test.ts
 *
 * The document must be published, put to a vote and without a final vote,
 * in an assembly in session. When some of its amendments hold the vote back
 * (finalVoteGate `blocking`), the test checks the refusal and changes
 * nothing. Otherwise it records the final vote by assent, leaving any
 * passage pending conciliation, checks that exactly the amendments presented
 * and never validated lapsed, annuls the vote and checks that exactly those
 * are presented again, pending validation. To see a lapse, pick a document
 * with every amendment decided or published but one presented and not
 * validated yet.
 *
 * IT WRITES (in the second case): a vote, maybe a consolidated version,
 * amendment statuses and events, and it annuls the vote it recorded. Dump
 * the development database first and restore it after. Skipped otherwise,
 * and nothing touching the database is imported then.
 */
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));

const enabled = Boolean(process.env.FINALVOTE_DB_TEST);

describe.skipIf(!enabled)(
  "the final vote's gate and its lapses, on the database",
  () => {
    afterAll(async () => {
      if (!enabled) return;
      const { db } = await import("../../db");
      await db.$client.end();
    });

    it(
      "refuses what blocks, lapses what nobody validated and brings it back on annulment",
      { timeout: 120_000 },
      async () => {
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
        const { resolveAssembly, resolveDocument } =
          await import("./resolvers");
        const documents = await import("./documents");

        const [user] = await db
          .select({ id: schema.users.id, name: schema.users.name })
          .from(schema.users)
          .limit(1);
        const admin = {
          user: { id: user!.id, name: user!.name, role: { name: "Admin" } },
          memberId: null,
          memberKind: null,
          isAdmin: true,
          permissions: [...ALL_PERMISSION_KEYS],
          can: () => true,
        } as unknown as Actor;
        const assembly = await resolveAssembly(
          admin,
          process.env.FINALVOTE_ASSEMBLY,
        );
        const found = await resolveDocument(
          admin,
          assembly.id,
          process.env.FINALVOTE_DOCUMENT,
        );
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
        await documents.annulFinalVote(voted, {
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
          await eventIds(
            "amendment_reopened",
            FINAL_VOTE_ANNULLED_REASON,
            voteId!,
          ),
        ).toEqual([...gate.lapsing].sort());
      },
    );
  },
);
