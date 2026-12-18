import { beforeAll, expect, it, vi } from "vitest";
import { describeDb, replaceFirstWord, useScratchData } from "../../testing/db";
import type { Actor } from "./actor";
import type { AssemblyRow } from "./assemblies";

/**
 * The amendments' stored `content_hash` (SRV-6, migration 0076) against a
 * real database, in `pnpm test:db` (DB_TEST, server/testing/db.ts).
 *
 * Read marks once hashed every public amendment on each request with
 * md5(ops::text || '|' || justification); the column must give exactly that
 * value, so the marks stored before the migration still read as read. The
 * suite checks the column against the expression for a new row and after an
 * update of its text, and that a mark stored with the old computation reads
 * `read` through loadReadMarks, and `changed` once the text changes.
 */
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));

describeDb("the amendments' content hash, on the database", () => {
  const data = useScratchData();
  let assembly: AssemblyRow;
  let user = { id: "", name: "" };
  let amendmentId = "";

  beforeAll(async () => {
    assembly = await data.assembly({ status: "convened" });
    user = await data.user({ name: "Lectora de prueba" });
    const [author] = await data.members([{ kind: "asociado" }]);
    const document = await data.structuredDocument({
      assemblyId: assembly.id,
      proponentMemberId: author,
    });
    const paragraph = document.blocks.find(
      (block) => block.type === "paragraph",
    )!;
    amendmentId = await data.amendment({
      documentId: document.id,
      baseVersionId: document.baseVersionId,
      authors: [author!],
      ops: replaceFirstWord(paragraph, "Cambio"),
    });
  });

  it("stores the hash the read marks computed per request, and keeps it current", async () => {
    const { db } = await import("../../db");
    const schema = await import("../../db/schema");
    const { eq, sql } = await import("drizzle-orm");
    const { loadReadMarks } = await import("./readMarks");

    const hashes = async () => {
      const [row] = await db
        .select({
          stored: schema.amendments.contentHash,
          computed: sql<string>`md5(${schema.amendments.ops}::text || '|' || ${schema.amendments.justification})`,
        })
        .from(schema.amendments)
        .where(eq(schema.amendments.id, amendmentId));
      return row!;
    };
    const first = await hashes();
    expect(first.stored).toMatch(/^[0-9a-f]{32}$/);
    expect(first.stored).toBe(first.computed);

    // A mark made before the column existed stored the computed md5.
    await db.insert(schema.amendmentReads).values({
      userId: user.id,
      amendmentId,
      revision: first.computed,
      readAt: new Date(),
    });
    const actor = {
      user: { id: user.id, name: user.name, role: { name: "Miembro" } },
      memberId: null,
      memberKind: null,
      isAdmin: false,
      permissions: [],
      can: () => false,
    } as unknown as Actor;
    const stateOf = async () =>
      (await loadReadMarks(db, actor, assembly)).amendments.find(
        (mark) => mark.id === amendmentId,
      )?.state;
    expect(await stateOf()).toBe("read");

    // Postgres recomputes it with the row: the mark now reads as changed.
    await db
      .update(schema.amendments)
      .set({ justification: "Otra justificación" })
      .where(eq(schema.amendments.id, amendmentId));
    const second = await hashes();
    expect(second.stored).toBe(second.computed);
    expect(second.stored).not.toBe(first.stored);
    expect(await stateOf()).toBe("changed");
  });
});
