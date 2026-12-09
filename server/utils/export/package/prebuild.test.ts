import { describe, expect, it } from "vitest";
import {
  PAGES_RETRY_AFTER_MIN_S,
  pagesJobStartAfter,
  pagesRetryAfter,
  PREBUILD_DELAY_MS,
  prebuildsIn,
} from "./prebuild";

describe("pagesJobStartAfter", () => {
  it("waits past the prebuild in a convened assembly", () => {
    for (const status of ["convened"]) {
      const seconds = pagesJobStartAfter(status);
      expect(seconds).toBeDefined();
      expect(seconds! * 1000).toBeGreaterThan(PREBUILD_DELAY_MS);
    }
  });

  it("runs at once where nothing is built ahead after each change", () => {
    for (const status of ["draft", "in_session", "closed"]) {
      expect(pagesJobStartAfter(status)).toBeUndefined();
    }
  });
});

describe("prebuildsIn", () => {
  it("builds a convened assembly's package after every change", () => {
    expect(prebuildsIn("convened", false)).toBe(true);
    expect(prebuildsIn("convened", true)).toBe(true);
  });

  it("never builds during a session, also one reopened from closed", () => {
    expect(prebuildsIn("in_session", false)).toBe(false);
    expect(prebuildsIn("in_session", true)).toBe(false);
  });

  it("builds once when a session closes, not on a later change", () => {
    expect(prebuildsIn("closed", true)).toBe(true);
    expect(prebuildsIn("closed", false)).toBe(false);
  });

  it("never builds an assembly back in draft", () => {
    expect(prebuildsIn("draft", true)).toBe(false);
  });
});

describe("pagesRetryAfter", () => {
  const queuedAt = 1_000_000;

  it("answers what is left of the job's startAfter", () => {
    expect(pagesRetryAfter(queuedAt, 180, queuedAt)).toBe(180);
    expect(pagesRetryAfter(queuedAt, 180, queuedAt + 60_000)).toBe(120);
    // Part of a second left counts as a whole one.
    expect(pagesRetryAfter(queuedAt, 180, queuedAt + 60_500)).toBe(120);
  });

  it("never answers under the floor", () => {
    expect(pagesRetryAfter(queuedAt, 180, queuedAt + 178_000)).toBe(
      PAGES_RETRY_AFTER_MIN_S,
    );
    expect(pagesRetryAfter(queuedAt, 180, queuedAt + 600_000)).toBe(
      PAGES_RETRY_AFTER_MIN_S,
    );
  });

  it("answers the floor for a job that runs at once", () => {
    expect(pagesRetryAfter(queuedAt, undefined, queuedAt)).toBe(
      PAGES_RETRY_AFTER_MIN_S,
    );
  });

  it("answers the whole wait of a job queued in a convened assembly", () => {
    const startAfter = pagesJobStartAfter("convened");
    expect(pagesRetryAfter(queuedAt, startAfter, queuedAt)).toBe(startAfter);
  });
});
