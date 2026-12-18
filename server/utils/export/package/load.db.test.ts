import { beforeAll, expect, it, vi } from "vitest";
import {
  describeDb,
  replaceFirstWord,
  useScratchData,
} from "../../../testing/db";
import type { AssemblyRow } from "../../domain/assemblies";

/**
 * What the documentation package reads (loadPackageSource) for a postponed
 * document, against a real database, in `pnpm test:db` (DB_TEST,
 * server/testing/db.ts). A postponed document stays public, frozen as it
 * was (user's decision of 2026-12-18): the package holds it like a
 * published one, in agenda order, with its published amendments
 * whatever their outcome and none that was never published, so a member
 * downloading the amendments it signs gets those too.
 */
vi.mock("../../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));

describeDb("the documentation package of a postponed document", () => {
  const data = useScratchData();
  let assembly: AssemblyRow;
  let publishedId = "";
  let postponedId = "";
  const postponedAmendments: Record<string, string> = {};

  beforeAll(async () => {
    const { db } = await import("../../../db");
    const schema = await import("../../../db/schema");
    const { eq } = await import("drizzle-orm");
    assembly = await data.assembly({ status: "in_session" });
    const [author] = await data.members([{ kind: "asociado" }]);
    const published = await data.structuredDocument({
      assemblyId: assembly.id,
      proponentMemberId: author,
    });
    publishedId = published.id;
    const postponed = await data.structuredDocument({
      assemblyId: assembly.id,
      proponentMemberId: author,
    });
    postponedId = postponed.id;
    const paragraphs = postponed.blocks.filter(
      (block) => block.type === "paragraph",
    );
    const seed = (
      index: number,
      stage: "submitted" | "published",
      status?: "approved",
    ) =>
      data.amendment({
        documentId: postponedId,
        baseVersionId: postponed.baseVersionId,
        authors: [author!],
        ops: replaceFirstWord(paragraphs[index]!, `Cambio${index + 1}`),
        stage,
        ...(status ? { status } : {}),
      });
    postponedAmendments.approved = await seed(0, "published", "approved");
    postponedAmendments.pending = await seed(1, "published");
    postponedAmendments.unpublished = await seed(2, "submitted");
    await db
      .update(schema.documents)
      .set({ status: "postponed" })
      .where(eq(schema.documents.id, postponedId));
  });

  it(
    "holds the postponed document with its published amendments",
    { timeout: 60_000 },
    async () => {
      const { loadPackageSource } = await import("./load");
      const source = await loadPackageSource(assembly.id);
      expect(source).not.toBeNull();

      const ids = source!.documents.map((document) => document.id);
      expect(ids.sort()).toEqual([publishedId, postponedId].sort());

      const document = source!.documents.find(
        (entry) => entry.id === postponedId,
      )!;
      expect(document.finalVote).toBeNull();
      expect(document.consolidatedVersionId).toBeNull();
      expect(document.amended).toBe(true);
      expect(
        document.amendments.map((amendment) => amendment.id).sort(),
      ).toEqual(
        [postponedAmendments.approved!, postponedAmendments.pending!].sort(),
      );

      // Its agenda item lists it, as the convocatoria always did.
      const listed = source!.items.flatMap((item) => item.documents);
      expect(listed).toHaveLength(2);
    },
  );
});
