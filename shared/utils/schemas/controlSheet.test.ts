import { describe, expect, it } from "vitest";
import { controlSheetItemBodySchema } from "./controlSheet";

const token = { updatedAt: null };

describe("controlSheetItemBodySchema", () => {
  it("refuses the old `listed`", () => {
    const listedOnly = controlSheetItemBodySchema.safeParse({
      listed: { value: true, ...token },
    });
    expect(listedOnly.success).toBe(false);
    const withTreated = controlSheetItemBodySchema.safeParse({
      listed: { value: false, ...token },
      treated: { value: true, ...token },
    });
    expect(withTreated.success).toBe(false);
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
