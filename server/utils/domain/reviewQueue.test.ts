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

const { requireReviewQueue, showsAmendmentWindow } = await import("./review");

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
