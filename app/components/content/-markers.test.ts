import { describe, expect, it } from "vitest";
import { markerStep, markersInTextOrder } from "./-markers";

describe("markersInTextOrder (ACC-ENM-14)", () => {
  it("puts the markers in the order of the text, dropping unplaced ones", () => {
    const entries = [
      ["art20", 1],
      ["art3", 2],
      ["gone", 3],
      ["art10", 4],
    ] as const;
    const positions = {
      art3: { top: 40 },
      art10: { top: 200 },
      art20: { top: 900 },
    };
    expect(markersInTextOrder(entries, positions).map(([id]) => id)).toEqual([
      "art3",
      "art10",
      "art20",
    ]);
  });

  it("keeps the given order on equal tops", () => {
    expect(
      markersInTextOrder(
        [
          ["b", 0],
          ["a", 0],
        ],
        { a: { top: 10 }, b: { top: 10 } },
      ).map(([id]) => id),
    ).toEqual(["b", "a"]);
  });
});

describe("markerStep (E-050)", () => {
  const ids = ["a", "b", "c"];

  it("steps with the arrows and stops at the ends", () => {
    expect(markerStep(ids, "a", "ArrowDown")).toBe("b");
    expect(markerStep(ids, "c", "ArrowDown")).toBe("c");
    expect(markerStep(ids, "b", "ArrowUp")).toBe("a");
    expect(markerStep(ids, "a", "ArrowUp")).toBe("a");
    expect(markerStep(ids, "b", "ArrowRight")).toBe("c");
    expect(markerStep(ids, "b", "ArrowLeft")).toBe("a");
  });

  it("jumps with Home and End, and ignores other keys", () => {
    expect(markerStep(ids, "b", "Home")).toBe("a");
    expect(markerStep(ids, "b", "End")).toBe("c");
    expect(markerStep(ids, "b", "Enter")).toBeNull();
    expect(markerStep([], null, "Home")).toBeNull();
  });
});
