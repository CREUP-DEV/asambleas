import { beforeAll, expect, it, vi } from "vitest";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import { describeDb, useScratchData } from "../../testing/db";
import type { LiveMessage } from "../domain/events";

/**
 * Check, against a real database, that the amendments push
 * (./amendmentsPush.ts) answers every reader what GET .../amendments?ids=
 * would: one read of the database for the whole room
 * (loadAmendmentsByIds), each reader's answer projected from it
 * (projectAmendmentsPush), against each reader's own read
 * (listDocumentAmendmentsByIds). In `pnpm test:db` (DB_TEST,
 * server/testing/db.ts), on the demo the setup seeds: the 80.ª AGO's
 * documents with the most amendments. It makes the readers: an account of
 * each role with and without a member, an account with no role, and one of
 * each of the amendments' authors; it deletes them at the end.
 */
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));

/** The demo's assembly (drizzle/seed.ts, SEED_DEMO). */
const DEMO_ASSEMBLY = "80-ago";

describeDb("amendments push, on the database", () => {
  const data = useScratchData();

  beforeAll(async () => {
    const { db } = await import("../../db");
    const schema = await import("../../db/schema");
    const { eq } = await import("drizzle-orm");
    const members = await db
      .select({ id: schema.members.id, kind: schema.members.kind })
      .from(schema.members)
      .orderBy(schema.members.acronym);
    const ofKind = (kind: string) =>
      members.find((member) => member.kind === kind)?.id;
    for (const role of [...Object.values(SYSTEM_ROLES), undefined]) {
      await data.user({ role });
      const kind =
        role === SYSTEM_ROLES.CEA
          ? "executive"
          : role === SYSTEM_ROLES.SECTORIAL
            ? "sectorial"
            : "asociado";
      await data.user({ role, memberId: ofKind(kind) });
    }
    const authors = await db
      .selectDistinct({ memberId: schema.amendmentAuthors.memberId })
      .from(schema.amendmentAuthors)
      .innerJoin(
        schema.amendments,
        eq(schema.amendments.id, schema.amendmentAuthors.amendmentId),
      )
      .limit(8);
    for (const { memberId } of authors) {
      await data.user({ role: SYSTEM_ROLES.ASOCIADO, memberId });
    }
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

      const parsed = parseAssemblySlug(DEMO_ASSEMBLY);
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
            (await loadCoProponentIds(db, [documentId])).get(documentId) ?? [],
        };
        const milestones = await loadMilestones(db, assembly.id);
        const presenterSeesValidated = await loadAnswersOnValidation(
          db,
          document,
        );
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
