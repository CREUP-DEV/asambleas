import { describe, expect, it } from "vitest";
import { pageBubbleAllowed } from "./-pageBubble";

const media = (fine: boolean) => (query: string) => ({
  matches: query === "(hover: hover) and (pointer: fine)" ? fine : false,
});

describe("pageBubbleAllowed", () => {
  it("shows with a mouse or a trackpad", () => {
    expect(pageBubbleAllowed(true, media(true))).toBe(true);
  });

  it("never on a touch screen", () => {
    expect(pageBubbleAllowed(true, media(false))).toBe(false);
  });

  it("never where the page turns it off", () => {
    expect(pageBubbleAllowed(false, media(true))).toBe(false);
  });

  it("never without matchMedia", () => {
    expect(pageBubbleAllowed(true, undefined)).toBe(false);
  });
});
