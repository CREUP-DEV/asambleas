import { describe, expect, it } from "vitest";
import { nextTouchSelection, selectionExcerpt } from "./-touchSelection";

const kept = { text: "las becas" };
const fresh = { text: "el sistema" };

describe("nextTouchSelection", () => {
  it("keeps a selection made with a finger", () => {
    expect(
      nextTouchSelection(null, {
        kind: "selection",
        selected: fresh,
        touch: true,
      }),
    ).toBe(fresh);
  });

  it("replaces it with a newer one", () => {
    expect(
      nextTouchSelection(kept, {
        kind: "selection",
        selected: fresh,
        touch: true,
      }),
    ).toBe(fresh);
  });

  it("keeps it when the selection collapses (a tap on «Más»)", () => {
    expect(
      nextTouchSelection(kept, {
        kind: "selection",
        selected: null,
        touch: true,
      }),
    ).toBe(kept);
  });

  it("drops it for a selection made with a mouse, which has its bar", () => {
    expect(
      nextTouchSelection(kept, {
        kind: "selection",
        selected: fresh,
        touch: false,
      }),
    ).toBeNull();
  });

  it("drops it on a tap inside the text, or when told to", () => {
    expect(nextTouchSelection(kept, { kind: "tap-inside" })).toBeNull();
    expect(nextTouchSelection(kept, { kind: "forget" })).toBeNull();
  });
});

describe("selectionExcerpt", () => {
  it("keeps a short text whole, on one line", () => {
    expect(selectionExcerpt("  las\n becas  ")).toBe("las becas");
  });

  it("cuts a long one with an ellipsis", () => {
    const text = "a".repeat(70);
    expect(selectionExcerpt(text, 10)).toBe(`${"a".repeat(10)}…`);
  });
});
