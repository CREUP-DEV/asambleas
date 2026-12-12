import { describe, expect, it } from "vitest";
import { centeredScrollLeft, scrollFadeClass } from "./-scrollFade";

describe("scrollFadeClass", () => {
  it("fades nothing when the whole row shows", () => {
    expect(scrollFadeClass({ left: true, right: true })).toBe("");
  });

  it("fades the end while more follows", () => {
    expect(scrollFadeClass({ left: true, right: false })).toBe(
      "max-sm:mask-r-from-[calc(100%-1.5rem)]",
    );
  });

  it("fades the start once scrolled past it", () => {
    expect(scrollFadeClass({ left: false, right: true })).toBe(
      "max-sm:mask-l-from-[calc(100%-1rem)]",
    );
  });

  it("fades both sides in the middle", () => {
    expect(scrollFadeClass({ left: false, right: false })).toContain(
      "max-sm:mask-l-from-",
    );
    expect(scrollFadeClass({ left: false, right: false })).toContain(
      "max-sm:mask-r-from-",
    );
  });

  it("fades at every width with `always`", () => {
    expect(scrollFadeClass({ left: true, right: false }, "always")).toBe(
      "mask-r-from-[calc(100%-1.5rem)]",
    );
  });
});

describe("centeredScrollLeft", () => {
  const row = { left: 0, width: 375 };

  it("puts the child in the middle of the row", () => {
    expect(
      centeredScrollLeft({
        scrollLeft: 0,
        scrollWidth: 1600,
        clientWidth: 375,
        row,
        child: { left: 600, width: 100 },
      }),
    ).toBe(463);
  });

  it("never scrolls before the start", () => {
    expect(
      centeredScrollLeft({
        scrollLeft: 0,
        scrollWidth: 1600,
        clientWidth: 375,
        row,
        child: { left: 10, width: 80 },
      }),
    ).toBe(0);
  });

  it("never scrolls past the end", () => {
    expect(
      centeredScrollLeft({
        scrollLeft: 1000,
        scrollWidth: 1600,
        clientWidth: 375,
        row,
        child: { left: 500, width: 70 },
      }),
    ).toBe(1225);
  });

  it("counts what is already scrolled", () => {
    expect(
      centeredScrollLeft({
        scrollLeft: 200,
        scrollWidth: 1600,
        clientWidth: 375,
        row,
        child: { left: 137.5, width: 100 },
      }),
    ).toBe(200);
  });
});
