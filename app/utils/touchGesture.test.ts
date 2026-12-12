import { describe, expect, it } from "vitest";
import {
  coarsePointerOnly,
  GESTURE_WINDOW_MS,
  isTouchGesture,
} from "./touchGesture";

const never = () => {
  throw new Error("coarseOnly asked");
};

describe("isTouchGesture", () => {
  it("reads a recent pointerdown first", () => {
    expect(
      isTouchGesture({
        recorded: { type: "touch", at: 1_000 },
        now: 1_600,
        // A long press on some mobile browsers says "mouse".
        eventPointerType: "mouse",
        coarseOnly: never,
      }),
    ).toBe(true);
    expect(
      isTouchGesture({
        recorded: { type: "pen", at: 1_000 },
        now: 1_700,
        coarseOnly: never,
      }),
    ).toBe(true);
    expect(
      isTouchGesture({
        recorded: { type: "mouse", at: 1_000 },
        now: 1_010,
        eventPointerType: "touch",
        coarseOnly: never,
      }),
    ).toBe(false);
  });

  it("forgets an old pointerdown and reads the event's own type", () => {
    const recorded = { type: "touch", at: 0 };
    const now = GESTURE_WINDOW_MS + 1;
    expect(
      isTouchGesture({
        recorded,
        now,
        eventPointerType: "mouse",
        coarseOnly: never,
      }),
    ).toBe(false);
    expect(
      isTouchGesture({
        recorded: null,
        now,
        eventPointerType: "touch",
        coarseOnly: never,
      }),
    ).toBe(true);
  });

  it("falls back to the device's pointers when nothing tells", () => {
    for (const eventPointerType of [undefined, null, ""]) {
      expect(
        isTouchGesture({
          recorded: null,
          now: 0,
          eventPointerType,
          coarseOnly: () => true,
        }),
      ).toBe(true);
      expect(
        isTouchGesture({
          recorded: { type: "", at: 0 },
          now: 0,
          eventPointerType,
          coarseOnly: () => false,
        }),
      ).toBe(false);
    }
  });
});

describe("coarsePointerOnly", () => {
  const media = (matches: Record<string, boolean>) => (query: string) => ({
    matches: matches[query] ?? false,
  });

  it("is a phone or a tablet without a fine pointer", () => {
    expect(coarsePointerOnly(media({ "(pointer: coarse)": true }))).toBe(true);
  });

  it("is not a laptop with a touch screen or a desktop", () => {
    expect(
      coarsePointerOnly(
        media({ "(pointer: coarse)": true, "(any-pointer: fine)": true }),
      ),
    ).toBe(false);
    expect(coarsePointerOnly(media({ "(any-pointer: fine)": true }))).toBe(
      false,
    );
    expect(coarsePointerOnly(undefined)).toBe(false);
  });
});
