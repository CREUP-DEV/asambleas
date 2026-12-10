import { describe, expect, it } from "vitest";
import type { LiveEventDto } from "~~/shared/types/api";
import {
  LIVE_HELD_EVENTS_MAX,
  dedupeLiveEvents,
  holdLiveBatch,
} from "./-hiddenHold";

const POLL: LiveEventDto = {
  type: "poll",
  entityType: "assembly",
  entityId: "a1",
};

function change(id: string, documentId?: string): LiveEventDto {
  return {
    type: "amendment_updated",
    entityType: "amendment",
    entityId: id,
    ...(documentId ? { documentId } : {}),
  };
}

describe("dedupeLiveEvents", () => {
  it("keeps each change once, in the order it first came", () => {
    expect(
      dedupeLiveEvents([change("x"), change("y"), change("x"), change("z")]),
    ).toEqual([change("x"), change("y"), change("z")]);
  });

  it("tells changes of different documents apart", () => {
    expect(dedupeLiveEvents([change("x", "d1"), change("x", "d2")])).toEqual([
      change("x", "d1"),
      change("x", "d2"),
    ]);
  });
});

describe("holdLiveBatch", () => {
  it("adds a batch to what is held, deduplicated", () => {
    expect(holdLiveBatch([], [change("x")], POLL)).toEqual([change("x")]);
    expect(
      holdLiveBatch([change("x")], [change("x"), change("y")], POLL),
    ).toEqual([change("x"), change("y")]);
  });

  it("gives way to a single poll when either side holds one", () => {
    expect(holdLiveBatch([change("x")], [POLL], POLL)).toEqual([POLL]);
    expect(holdLiveBatch([POLL], [change("x")], POLL)).toEqual([POLL]);
    expect(holdLiveBatch([POLL], [POLL], POLL)).toEqual([POLL]);
  });

  it("turns into a single poll past the cap", () => {
    const many = Array.from({ length: LIVE_HELD_EVENTS_MAX }, (_, index) =>
      change(`a${index}`),
    );
    expect(holdLiveBatch([], many, POLL)).toHaveLength(LIVE_HELD_EVENTS_MAX);
    expect(holdLiveBatch(many, [change("one-more")], POLL)).toEqual([POLL]);
    // Repeats do not count towards the cap.
    expect(holdLiveBatch(many, [change("a0")], POLL)).toHaveLength(
      LIVE_HELD_EVENTS_MAX,
    );
  });
});
