import { afterEach, describe, expect, it, vi } from "vitest";
import type { LiveScrollDto, LiveTallyDto } from "~~/shared/types/api";
import { LIVE_TALLY_TTL_MS } from "~~/shared/utils/schemas/assembly";
import { CONTROL_TTL_MS } from "./projectionControl";
import {
  clearLiveScrollForTests,
  endLiveTally,
  publishLiveScroll,
  publishLiveTally,
  readLiveScroll,
  readLiveTally,
  subscribeToLiveScroll,
  subscribeToLiveTally,
  takeLiveScrollTicket,
  takeLiveTallyTicket,
} from "./scroll";

const counting: LiveTallyDto = {
  tally: {
    subject: { type: "amendment", id: "a1" },
    question: null,
    method: "secret",
    reveal: "end",
    counts: null,
    present: 30,
    majority: "simple",
  },
  at: "2026-11-19T10:00:00.000Z",
};

afterEach(() => {
  clearLiveScrollForTests();
  vi.useRealTimers();
});

describe("live tally", () => {
  it("keeps the last announcement and ends it with null", () => {
    const seen: LiveTallyDto[] = [];
    subscribeToLiveTally("as1", (tally) => seen.push(tally));
    publishLiveTally("as1", counting);
    expect(readLiveTally("as1")).toEqual(counting);
    publishLiveTally("as1", { tally: null, at: counting.at });
    expect(readLiveTally("as1")).toBeNull();
    expect(seen.map((entry) => entry.tally)).toEqual([counting.tally, null]);
  });
});

describe("endLiveTally", () => {
  it("forgets the kept count without telling the streams", () => {
    const seen: LiveTallyDto[] = [];
    subscribeToLiveTally("as1", (tally) => seen.push(tally));
    publishLiveTally("as1", counting);
    publishLiveTally("as2", counting);
    endLiveTally("as1");
    expect(readLiveTally("as1")).toBeNull();
    expect(readLiveTally("as2")).toEqual(counting);
    expect(seen.map((entry) => entry.tally)).toEqual([counting.tally]);
  });
});

describe("live tally expiry", () => {
  it("outlasts a hidden console's repeat, as projection control does", () => {
    expect(LIVE_TALLY_TTL_MS).toBeGreaterThanOrEqual(CONTROL_TTL_MS);
  });

  it("ends a count nobody repeats and tells the streams", () => {
    vi.useFakeTimers();
    const seen: LiveTallyDto[] = [];
    subscribeToLiveTally("as1", (tally) => seen.push(tally));
    publishLiveTally("as1", counting);
    vi.advanceTimersByTime(LIVE_TALLY_TTL_MS - 1);
    expect(readLiveTally("as1")).toEqual(counting);
    vi.advanceTimersByTime(1);
    expect(readLiveTally("as1")).toBeNull();
    expect(seen.map((entry) => entry.tally)).toEqual([counting.tally, null]);
  });

  it("restarts the wait on each repeat", () => {
    vi.useFakeTimers();
    publishLiveTally("as1", counting);
    vi.advanceTimersByTime(LIVE_TALLY_TTL_MS - 1000);
    publishLiveTally("as1", counting);
    vi.advanceTimersByTime(LIVE_TALLY_TTL_MS - 1000);
    expect(readLiveTally("as1")).toEqual(counting);
    vi.advanceTimersByTime(1000);
    expect(readLiveTally("as1")).toBeNull();
  });

  it("sends nothing more once ended or projected", () => {
    vi.useFakeTimers();
    const seen: LiveTallyDto[] = [];
    subscribeToLiveTally("as1", (tally) => seen.push(tally));
    publishLiveTally("as1", counting);
    publishLiveTally("as1", { tally: null, at: counting.at });
    publishLiveTally("as2", counting);
    endLiveTally("as2");
    vi.advanceTimersByTime(LIVE_TALLY_TTL_MS * 2);
    expect(seen.map((entry) => entry.tally)).toEqual([counting.tally, null]);
  });
});

describe("live tally order", () => {
  it("drops a push that arrived before one already published", () => {
    const seen: LiveTallyDto[] = [];
    subscribeToLiveTally("as1", (tally) => seen.push(tally));
    const late = takeLiveTallyTicket();
    const end = takeLiveTallyTicket();
    expect(publishLiveTally("as1", { tally: null, at: counting.at }, end)).toBe(
      true,
    );
    expect(publishLiveTally("as1", counting, late)).toBe(false);
    expect(readLiveTally("as1")).toBeNull();
    expect(seen.map((entry) => entry.tally)).toEqual([null]);
  });

  it("keeps the order per assembly", () => {
    const first = takeLiveTallyTicket();
    const second = takeLiveTallyTicket();
    expect(publishLiveTally("as1", counting, second)).toBe(true);
    expect(publishLiveTally("as2", counting, first)).toBe(true);
    expect(readLiveTally("as2")).toEqual(counting);
  });
});

describe("live scroll order", () => {
  const at = (page: number): LiveScrollDto => ({
    documentId: "d1",
    anchor: { page, offset: 0 },
    at: "2026-11-19T10:00:00.000Z",
  });

  it("drops a position that arrived before one already published", () => {
    const seen: LiveScrollDto[] = [];
    subscribeToLiveScroll("as1", (scroll) => seen.push(scroll));
    const early = takeLiveScrollTicket();
    const late = takeLiveScrollTicket();
    expect(publishLiveScroll("as1", at(2), late)).toBe(true);
    expect(publishLiveScroll("as1", at(1), early)).toBe(false);
    expect(readLiveScroll("as1")).toEqual(at(2));
    expect(seen).toEqual([at(2)]);
  });

  it("still publishes a position without a ticket", () => {
    expect(publishLiveScroll("as1", at(1))).toBe(true);
    expect(readLiveScroll("as1")).toEqual(at(1));
  });

  it("keeps the order per assembly", () => {
    const first = takeLiveScrollTicket();
    const second = takeLiveScrollTicket();
    expect(publishLiveScroll("as2", at(2), second)).toBe(true);
    expect(publishLiveScroll("as1", at(1), first)).toBe(true);
    expect(readLiveScroll("as1")).toEqual(at(1));
  });

  it("is not blocked by a ticket never published", () => {
    takeLiveScrollTicket();
    const later = takeLiveScrollTicket();
    expect(publishLiveScroll("as1", at(3), later)).toBe(true);
  });

  it("keeps positions and counts apart", () => {
    const tally = takeLiveTallyTicket();
    const scroll = takeLiveScrollTicket();
    expect(publishLiveScroll("as1", at(1), scroll)).toBe(true);
    expect(publishLiveTally("as1", counting, tally)).toBe(true);
    const scrollAgain = takeLiveScrollTicket();
    const tallyAgain = takeLiveTallyTicket();
    expect(publishLiveTally("as1", counting, tallyAgain)).toBe(true);
    expect(publishLiveScroll("as1", at(2), scrollAgain)).toBe(true);
  });

  it("forgets the tickets when cleared", () => {
    const old = takeLiveScrollTicket();
    const newer = takeLiveScrollTicket();
    publishLiveScroll("as1", at(2), newer);
    clearLiveScrollForTests();
    expect(publishLiveScroll("as1", at(1), old)).toBe(true);
    expect(readLiveScroll("as1")).toEqual(at(1));
  });
});
