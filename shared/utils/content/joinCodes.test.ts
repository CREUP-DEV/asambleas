import { afterEach, describe, expect, it, vi } from "vitest";
import { joinCodes } from "./joinCodes";

describe("joinCodes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("joins codes the locale's way", () => {
    expect(joinCodes(["E3", "E5"], "es")).toBe("E3 y E5");
    // British English, the app's English: no serial comma.
    expect(joinCodes(["E3", "E5", "E7"], "en")).toBe("E3, E5 and E7");
    expect(joinCodes(["E3"], "es")).toBe("E3");
    expect(joinCodes(["E3", "E5"], "ca")).toBe("E3 i E5");
    // "val" is no language Intl knows: it joins as Valencian through its tag.
    expect(joinCodes(["E3", "E5"], "val")).toBe("E3 i E5");
  });

  it("joins with commas where Intl has no ListFormat", () => {
    vi.stubGlobal("Intl", {});
    expect(joinCodes(["E3", "E5"], "es")).toBe("E3, E5");
  });
});
