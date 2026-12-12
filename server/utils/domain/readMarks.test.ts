import { describe, expect, it, vi } from "vitest";
import type { H3Event } from "h3";
import { readStateOf } from "~~/shared/utils/readMarks";
import {
  amendmentReads,
  amendments,
  documentReads,
  documents,
} from "../../db/schema";
import type { Actor } from "./actor";
import { documentRevision, setReadMarks } from "./readMarks";

// setReadMarks (REC-18): a transaction whose reads answer per table, and
// count how often each table is read.
const reads = vi.hoisted(() => new Map<unknown, number>());
const answers = vi.hoisted(() => new Map<unknown, unknown[]>());
vi.mock("../../db", () => {
  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: async () => {
          reads.set(table, (reads.get(table) ?? 0) + 1);
          return answers.get(table) ?? [];
        },
      }),
    }),
    insert: () => ({
      values: () => ({ onConflictDoUpdate: async () => undefined }),
    }),
    delete: () => ({ where: async () => undefined }),
  };
  return {
    db: { transaction: async (run: (t: typeof tx) => unknown) => run(tx) },
  };
});
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));
vi.mock("./presenters", () => ({ loadCoProponentIds: async () => new Map() }));
vi.mock("./audit", () => ({ recordAudit: async () => undefined }));

describe("setReadMarks", () => {
  it("reads what can be marked once, and answers the marks after the write", async () => {
    reads.clear();
    answers.set(documents, [
      {
        id: "d1",
        baseVersionId: "v1",
        fileUrl: null,
        generated: null,
        proponentMemberId: null,
      },
    ]);
    answers.set(amendments, [
      { id: "a1", documentId: "d1", status: "submitted", revision: "r1" },
    ]);
    answers.set(documentReads, [{ id: "d1", revision: "v1|" }]);
    answers.set(amendmentReads, []);
    const actor = { user: { id: "u1" }, memberId: null } as unknown as Actor;

    const dto = await setReadMarks(
      {} as H3Event,
      actor,
      { id: "as1" },
      {
        documentIds: ["d1"],
        read: true,
      },
    );

    expect(reads.get(documents)).toBe(1);
    expect(reads.get(amendments)).toBe(1);
    expect(dto.documents).toEqual([{ id: "d1", state: "read", own: false }]);
    expect(dto.amendments).toEqual([
      { id: "a1", documentId: "d1", state: "unread", own: false, open: true },
    ]);
  });
});

describe("documentRevision", () => {
  it("follows a document's base version and its PDF", () => {
    const before = documentRevision({
      baseVersionId: "v1",
      fileUrl: null,
      generated: null,
    });
    expect(
      documentRevision({ baseVersionId: "v2", fileUrl: null, generated: null }),
    ).not.toBe(before);
    expect(
      documentRevision({
        baseVersionId: "v1",
        fileUrl: "a.pdf",
        generated: null,
      }),
    ).not.toBe(before);
  });

  it("leaves the acta de acuerdos' base out: read once, it stays read", () => {
    // Written again from the votes after each item vote (user's decision
    // of 2026-11-24).
    const acta = (baseVersionId: string | null) =>
      documentRevision({
        baseVersionId,
        fileUrl: null,
        generated: "agreements_record",
      });
    const marked = acta("v1");
    expect(readStateOf(marked, acta("v2"))).toBe("read");
    expect(readStateOf(marked, acta("v7"))).toBe("read");
    expect(readStateOf(undefined, acta("v2"))).toBe("unread");
    // A PDF put in its place is new to read.
    expect(
      documentRevision({
        baseVersionId: "v2",
        fileUrl: "acta.pdf",
        generated: "agreements_record",
      }),
    ).not.toBe(marked);
  });
});
