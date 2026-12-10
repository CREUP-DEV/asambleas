import { describe, expect, it } from "vitest";
import { alternativesVoteBodySchema } from "./vote";

const updatedAt = "2026-12-10T10:00:00.000Z";

describe("alternativesVoteBodySchema", () => {
  it("takes no `present` (M-118): one sent is dropped, never kept", () => {
    const parsed = alternativesVoteBodySchema.safeParse({
      method: "show_of_hands",
      options: [
        { items: [{ id: "a1", updatedAt }], count: 10 },
        { items: [{ id: "a2", updatedAt }], count: 4 },
      ],
      abstentions: 1,
      present: 40,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty("present");
    expect(parsed.data?.abstentions).toBe(1);
  });
});
