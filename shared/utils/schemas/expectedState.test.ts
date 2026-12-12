import { describe, expect, it } from "vitest";
import { headcountBodySchema, headcountUpdateBodySchema } from "./headcount";
import { alternativesVoteBodySchema, voteInputSchema } from "./vote";

/**
 * The expected-state tokens of CON-3 and CON-8 survive parsing (a plain
 * z.object drops an unknown key, and the check would silently never run),
 * and stay optional for a page of an earlier release.
 */
const countId = "c".repeat(24);
const updatedAt = "2026-12-12T10:00:00.000Z";

describe("expectedHeadcountId (CON-3)", () => {
  it("is kept on a vote, null included, and optional", () => {
    for (const expectedHeadcountId of ["count-2", null]) {
      const parsed = voteInputSchema.parse({
        method: "show_of_hands",
        inFavor: 3,
        expectedHeadcountId,
      });
      expect(parsed.expectedHeadcountId).toBe(expectedHeadcountId);
    }
    expect(
      voteInputSchema.parse({ method: "show_of_hands", inFavor: 3 }),
    ).not.toHaveProperty("expectedHeadcountId");
  });

  it("is kept on a vote between alternatives", () => {
    const parsed = alternativesVoteBodySchema.parse({
      method: "show_of_hands",
      options: [
        { items: [{ id: "a1", updatedAt }], count: 10 },
        { items: [{ id: "a2", updatedAt }], count: 4 },
      ],
      expectedHeadcountId: "count-2",
    });
    expect(parsed.expectedHeadcountId).toBe("count-2");
  });
});

describe("expectedLatestId (CON-8)", () => {
  it("is kept on a new count, null included, and optional", () => {
    for (const expectedLatestId of [countId, null]) {
      expect(
        headcountBodySchema.parse({ entries: [], expectedLatestId })
          .expectedLatestId,
      ).toBe(expectedLatestId);
    }
    expect(headcountBodySchema.safeParse({ entries: [] }).success).toBe(true);
  });

  it("is refused on a correction, which has its own token", () => {
    expect(
      headcountUpdateBodySchema.safeParse({
        entries: [],
        updatedAt,
        expectedLatestId: countId,
      }).success,
    ).toBe(false);
    expect(
      headcountUpdateBodySchema.safeParse({ entries: [], updatedAt }).success,
    ).toBe(true);
  });
});
