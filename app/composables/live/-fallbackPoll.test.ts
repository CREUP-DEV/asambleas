import { describe, expect, it } from "vitest";
import {
  LIVE_FALLBACK_POLL_JITTER,
  LIVE_FALLBACK_POLL_STEPS_MS,
  fallbackPollDelay,
} from "./-fallbackPoll";

describe("fallbackPollDelay", () => {
  it("waits 15 s, then 30 s, then 60 s for good", () => {
    expect(fallbackPollDelay(0, 0.5)).toBe(15_000);
    expect(fallbackPollDelay(1, 0.5)).toBe(30_000);
    expect(fallbackPollDelay(2, 0.5)).toBe(60_000);
    expect(fallbackPollDelay(3, 0.5)).toBe(60_000);
    expect(fallbackPollDelay(40, 0.5)).toBe(60_000);
  });

  it("moves each wait up to a fifth either way", () => {
    expect(LIVE_FALLBACK_POLL_JITTER).toBe(0.2);
    expect(fallbackPollDelay(0, 0)).toBe(12_000);
    expect(fallbackPollDelay(0, 0.999_999)).toBeLessThanOrEqual(18_000);
    expect(fallbackPollDelay(0, 0.999_999)).toBeGreaterThan(17_900);
    expect(fallbackPollDelay(2, 0)).toBe(48_000);
  });

  it("keeps out-of-range inputs within the schedule", () => {
    expect(fallbackPollDelay(-1, 0.5)).toBe(15_000);
    expect(fallbackPollDelay(0, -1)).toBe(12_000);
    expect(fallbackPollDelay(0, 2)).toBe(18_000);
  });

  it("never polls sooner than the first step allows", () => {
    for (let step = 0; step < 10; step += 1) {
      expect(fallbackPollDelay(step, 0)).toBeGreaterThanOrEqual(
        LIVE_FALLBACK_POLL_STEPS_MS[0] * (1 - LIVE_FALLBACK_POLL_JITTER),
      );
    }
  });
});
