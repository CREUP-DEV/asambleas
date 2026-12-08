import { describe, expect, it } from "vitest";
import { controlSheetItemBodySchema } from "./controlSheet";

const token = { updatedAt: null };

describe("controlSheetItemBodySchema", () => {
  it("still accepts the old `listed` a tab of an earlier release sends", () => {
    const listedOnly = controlSheetItemBodySchema.safeParse({
      listed: { value: true, ...token },
    });
    expect(listedOnly.success).toBe(true);
    const withTreated = controlSheetItemBodySchema.safeParse({
      listed: { value: false, ...token },
      treated: { value: true, ...token },
    });
    expect(withTreated.success).toBe(true);
  });

  it("stays strict about any other key, and refuses an empty body", () => {
    expect(
      controlSheetItemBodySchema.safeParse({
        added: { value: true, ...token },
      }).success,
    ).toBe(false);
    expect(controlSheetItemBodySchema.safeParse({}).success).toBe(false);
  });
});
