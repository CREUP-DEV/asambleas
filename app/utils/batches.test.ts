import { describe, expect, it } from "vitest";
import { mapInBatches } from "./batches";

/** A promise resolved by hand, to see what runs at once. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("mapInBatches", () => {
  it("gives the results in the items' order", async () => {
    const results = await mapInBatches([3, 1, 2, 5, 4], 2, async (value) => {
      await new Promise((done) => setTimeout(done, value));
      return value * 10;
    });
    expect(results).toEqual([30, 10, 20, 50, 40]);
  });

  it("runs at most `size` at a time, a batch after the one before", async () => {
    const started: number[] = [];
    const gates = [0, 1, 2, 3, 4].map(() => deferred<null>());
    const done = mapInBatches([0, 1, 2, 3, 4], 2, async (value, index) => {
      expect(index).toBe(value);
      started.push(value);
      await gates[value]!.promise;
      return value;
    });
    await Promise.resolve();
    expect(started).toEqual([0, 1]);
    gates[0]!.resolve(null);
    await Promise.resolve();
    expect(started).toEqual([0, 1]);
    gates[1]!.resolve(null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual([0, 1, 2, 3]);
    gates[2]!.resolve(null);
    gates[3]!.resolve(null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual([0, 1, 2, 3, 4]);
    gates[4]!.resolve(null);
    expect(await done).toEqual([0, 1, 2, 3, 4]);
  });

  it("asks nothing for no items, and takes a size below one as one", async () => {
    expect(await mapInBatches([], 4, async () => 1)).toEqual([]);
    expect(await mapInBatches([1, 2], 0, async (value) => value)).toEqual([
      1, 2,
    ]);
  });

  it("rejects with the first failure", async () => {
    await expect(
      mapInBatches([1, 2], 4, async (value) => {
        if (value === 2) throw new Error("boom");
        return value;
      }),
    ).rejects.toThrow("boom");
  });
});
