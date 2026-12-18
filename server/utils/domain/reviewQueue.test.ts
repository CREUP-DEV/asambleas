import { describe, expect, it, vi } from "vitest";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import { testActor } from "../../testing/actor";

// Who opens the validation inbox (GET .../review): whoever validates
// documents or amendments, and nobody else.
vi.mock("../../db", () => ({ db: {} }));
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));
vi.mock("../auth/rbac", () => ({
  getEffectivePermissions: vi.fn(),
  isAdmin: (name: string | null | undefined) => name === "Admin",
}));

const { draftWhere, requireReviewQueue, showsAmendmentWindow } =
  await import("./review");

// The home page's draft line (UXM-11): only a plain draft carries the close
// of its document's amendment window.
describe("showsAmendmentWindow", () => {
  const draft = {
    status: "draft",
    kind: "partial",
    correctionRequestedAt: null,
    correctionNote: null,
  };

  it("carries it for a plain draft", () => {
    expect(showsAmendmentWindow(draft)).toBe(true);
  });

  it("leaves out a transactional, never presented late", () => {
    expect(showsAmendmentWindow({ ...draft, kind: "transactional" })).toBe(
      false,
    );
  });

  it("leaves out a correction and a presented amendment", () => {
    expect(
      showsAmendmentWindow({ ...draft, correctionRequestedAt: new Date() }),
    ).toBe(false);
    expect(showsAmendmentWindow({ ...draft, correctionNote: "Fix it" })).toBe(
      false,
    );
    expect(showsAmendmentWindow({ ...draft, status: "submitted" })).toBe(false);
  });
});

// Where a draft acts on the home page (UXM-11), as «Mías» places it.
describe("draftWhere", () => {
  const blocks = [
    { id: "h", type: "heading", level: 2, text: "3. Devolución" },
    { id: "p1", type: "paragraph", text: "Uno" },
    { id: "l1", type: "list_item", text: "Primero", list: "ordered" },
    { id: "p2", type: "paragraph", text: "Dos" },
  ] as never[];
  const replace = (blockId: string) =>
    [
      {
        op: "replace",
        blockId,
        block: { id: blockId, type: "paragraph", text: "Otro" },
      },
    ] as never[];
  const draft = (
    over: Partial<{
      draftOps: never[] | null;
      baseVersionId: string | null;
      assemblyId: string;
    }> = {},
  ) => ({
    draftOps: replace("p2"),
    baseVersionId: "ver0",
    assemblyId: "s1",
    ...over,
  });

  it("labels a draft by the first block it changes, by kind as its assembly does", () => {
    const byKind = vi.fn((assemblyId: string) => assemblyId === "s1");
    const whereOf = draftWhere([{ id: "ver0", blocks }], byKind);
    // By kind: the list item is no paragraph, so «Dos» is the second.
    expect(whereOf(draft())).toEqual({
      heading: "3. Devolución",
      paragraph: 2,
    });
    // Its text's labels are built once for all its drafts.
    expect(whereOf(draft({ draftOps: replace("p1") }))).toEqual({
      heading: "3. Devolución",
      paragraph: 1,
    });
    expect(byKind).toHaveBeenCalledTimes(1);
    // An earlier assembly counts every block.
    expect(draftWhere([{ id: "ver0", blocks }], () => false)(draft())).toEqual({
      heading: "3. Devolución",
      paragraph: 3,
    });
  });

  it("is null for anything but a draft, and when nothing places it", () => {
    const whereOf = draftWhere([{ id: "ver0", blocks }], () => true);
    expect(whereOf(draft({ draftOps: null }))).toBeNull();
    expect(whereOf(draft({ baseVersionId: "other" }))).toBeNull();
    expect(whereOf(draft({ draftOps: replace("gone") }))).toBeNull();
  });
});

describe("requireReviewQueue", () => {
  it("lets document and amendment reviewers through, and an Admin", () => {
    for (const actor of [
      testActor({ permissions: [PERMISSION_KEYS.DOCUMENT_MANAGE] }),
      testActor({ permissions: [PERMISSION_KEYS.AMENDMENT_REVIEW] }),
      // amendment:manage holds amendment:review (PERMISSION_IMPLIED_BY).
      testActor({ permissions: [PERMISSION_KEYS.AMENDMENT_MANAGE] }),
      testActor({ role: SYSTEM_ROLES.ADMIN }),
    ]) {
      expect(() => requireReviewQueue(actor)).not.toThrow();
    }
  });

  it("refuses anyone else", () => {
    for (const actor of [
      testActor(),
      testActor({ permissions: [PERMISSION_KEYS.SESSION_MODERATE] }),
      testActor({ permissions: [PERMISSION_KEYS.CONTROL_SHEET_EDIT] }),
    ]) {
      expect(() => requireReviewQueue(actor)).toThrow(
        expect.objectContaining({ statusCode: 403 }),
      );
    }
  });
});
