import { describe, expect, it, vi } from "vitest";
import { createLastResultCache } from "./-lastResult";

describe("createLastResultCache", () => {
  it("returns the same result for an equal key without computing again", () => {
    const cache = createLastResultCache<{ value: number }>();
    const base = [{ id: "b1" }];
    const compute = vi.fn(() => ({ value: 1 }));
    const first = cache([base, '[{"op":"x"}]', "a1", 0], compute);
    // A reload: the operations come as a new array with the same JSON.
    const second = cache([base, '[{"op":"x"}]', "a1", 0], compute);
    expect(second).toBe(first);
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it("computes again when any part of the key changes", () => {
    const cache = createLastResultCache<number>();
    const base = [{ id: "b1" }];
    let calls = 0;
    const compute = () => ++calls;
    expect(cache([base, "ops", "a1"], compute)).toBe(1);
    // New operations.
    expect(cache([base, "ops2", "a1"], compute)).toBe(2);
    // A new base (the text changed), even with the same content.
    expect(cache([[{ id: "b1" }], "ops2", "a1"], compute)).toBe(3);
    // Another amendment.
    expect(cache([[{ id: "b1" }], "ops2", "a2"], compute)).toBe(4);
  });

  it("keeps only the last key", () => {
    const cache = createLastResultCache<string>();
    expect(cache(["a"], () => "A")).toBe("A");
    expect(cache(["b"], () => "B")).toBe("B");
    expect(cache(["a"], () => "A again")).toBe("A again");
  });

  it("does not keep a key the caller changes afterwards", () => {
    const cache = createLastResultCache<string>();
    const key: unknown[] = ["a"];
    expect(cache(key, () => "A")).toBe("A");
    key[0] = "b";
    expect(cache(["a"], () => "A again")).toBe("A");
  });
});
