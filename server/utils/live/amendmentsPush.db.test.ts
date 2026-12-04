import { afterAll, describe, expect, it, vi } from "vitest";
import type { LiveMessage } from "../domain/events";

/**
 * Opt-in check, against a real database, that the amendments push
 * (./amendmentsPush.ts) answers every reader what GET .../amendments?ids=
 * would: one read of the database for the whole room
 * (loadAmendmentsByIds), each reader's answer projected from it
 * (projectAmendmentsPush), against each reader's own read
 * (listDocumentAmendmentsByIds):
 *
 *   AMENDMENTS_PUSH_DB_TEST=1 AMENDMENTS_PUSH_ASSEMBLY=80-ago \
 *     pnpm exec vitest run server/utils/live/amendmentsPush.db.test.ts
 *
 * Read only. It takes the documents of that assembly with the most
 * amendments and up to three accounts of each role (with and without a
 * member), plus accounts of the amendments' authors. Skipped otherwise,
 * and nothing touching the database is imported then.
 */
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));

const enabled = Boolean(process.env.AMENDMENTS_PUSH_DB_TEST);

describe.skipIf(!enabled)("amendments push, on the database", () => {
  afterAll(async () => {
    if (!enabled) return;
    const { db } = await import("../../db");
    await db.$client.end();
  });

  it(
    "answers every reader what its own read of the ids answers",
    { timeout: 600_000 },
    async () => {
      const { db } = await import("../../db");
      const schema = await import("../../db/schema");
      const { and, desc, eq, sql } = await import("drizzle-orm");
      const { parseAssemblySlug } = await import("~~/shared/utils/slug");
      const { PARTIAL_AMENDMENTS_MAX } =
        await import("~~/shared/utils/partialAmendments");
      const { loadActorForUser } = await import("../domain/actor");
      const { canSeeDocument } = await import("../domain/visibility");
      const { loadMilestones } = await import("../domain/documents");
      const { loadAnswersOnValidation } =
        await import("../domain/executiveMembers");
      const { loadCoProponentIds } = await import("../domain/presenters");
      const domain = await import("../domain/amendments");
      const { projectAmendmentsPush } = await import("./amendmentsPush");

      const parsed = parseAssemblySlug(
        process.env.AMENDMENTS_PUSH_ASSEMBLY ?? "",
      );
      expect(parsed).not.toBeNull();
      const assembly = (await db.query.assemblies.findFirst({
        where: and(
          eq(schema.assemblies.type, parsed!.type),
          eq(schema.assemblies.number, parsed!.number),
        ),
      }))!;
      expect(assembly).toBeDefined();
      const docs = await db
        .select({ id: schema.documents.id })
        .from(schema.documents)
        .innerJoin(
          schema.amendments,
          eq(schema.amendments.documentId, schema.documents.id),
        )
        .where(eq(schema.documents.assemblyId, assembly.id))
        .groupBy(schema.documents.id)
        .orderBy(desc(sql`count(${schema.amendments.id})`))
        .limit(4);
      expect(docs.length).toBeGreaterThan(0);

      const users = await db
        .select({
          id: schema.users.id,
          role: schema.roles.name,
          memberId: schema.users.memberId,
        })
        .from(schema.users)
        .leftJoin(schema.roles, eq(schema.roles.id, schema.users.roleId));
      const byRole = new Map<string, string[]>();
      for (const user of users) {
        const key = `${user.role}|${user.memberId ? "member" : "none"}`;
        const list = byRole.get(key) ?? [];
        if (list.length < 3) list.push(user.id);
        byRole.set(key, list);
      }
      const authors = await db
        .selectDistinct({ id: schema.users.id })
        .from(schema.users)
        .innerJoin(
          schema.amendmentAuthors,
          eq(schema.amendmentAuthors.memberId, schema.users.memberId),
        )
        .limit(8);
      const actors = (
        await Promise.all(
          [
            ...new Set([
              ...[...byRole.values()].flat(),
              ...authors.map((row) => row.id),
            ]),
          ].map((id) => loadActorForUser(id)),
        )
      ).filter((actor) => actor !== null);

      let compared = 0;
      for (const { id: documentId } of docs) {
        const row = await db.query.documents.findFirst({
          where: eq(schema.documents.id, documentId),
        });
        const document = {
          ...row!,
          coProponentMemberIds:
            (await loadCoProponentIds([documentId])).get(documentId) ?? [],
        };
        const milestones = await loadMilestones(assembly.id);
        const presenterSeesValidated = await loadAnswersOnValidation(document);
        const ids = (
          await db
            .select({ id: schema.amendments.id })
            .from(schema.amendments)
            .where(eq(schema.amendments.documentId, documentId))
            .orderBy(schema.amendments.id)
        ).map((item) => item.id);
        for (
          let start = 0;
          start < ids.length;
          start += PARTIAL_AMENDMENTS_MAX
        ) {
          const chunk = ids.slice(start, start + PARTIAL_AMENDMENTS_MAX);
          const asked = new Map<string, LiveMessage[]>(
            chunk.map((id) => [
              id,
              [
                {
                  assemblyId: assembly.id,
                  entityType: "amendment",
                  entityId: id,
                  type: "amendment_approved",
                  documentId,
                },
              ],
            ]),
          );
          const data = await domain.loadAmendmentsByIds(documentId, chunk, {
            positions: true,
            executiveIds: true,
          });
          for (const actor of actors) {
            const push = projectAmendmentsPush({
              assembly,
              document,
              milestones,
              presenterSeesValidated,
              data,
              asked,
              actor,
            });
            if (!canSeeDocument(actor, document)) {
              expect(push).toBeNull();
              continue;
            }
            const ctx = domain.buildDocumentAmendmentContext(
              actor,
              assembly,
              document,
              milestones,
              presenterSeesValidated,
            );
            const read = await domain.listDocumentAmendmentsByIds(ctx, chunk);
            expect(push, `${documentId} ${actor.user.id}`).toEqual({
              documentId,
              ids: chunk,
              ...read,
            });
            compared += 1;
          }
        }
      }
      expect(compared).toBeGreaterThan(0);
    },
  );
});
