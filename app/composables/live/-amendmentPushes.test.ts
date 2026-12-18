import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveType } from "~~/shared/constants/activity";
import type {
  AmendmentDto,
  LiveAmendmentsPushDto,
  LiveEventDto,
} from "~~/shared/types/api";
import { amendmentPushTracker } from "./-amendmentPushes";

function change(
  id: string,
  type: LiveType = "amendment_approved",
): LiveEventDto {
  return { type, entityType: "amendment", entityId: id, documentId: "d1" };
}

function dto(id: string, status = "approved"): AmendmentDto {
  return { id, status } as unknown as AmendmentDto;
}

function push(
  ids: string[],
  amendments: AmendmentDto[],
  overrides: Partial<LiveAmendmentsPushDto> = {},
): string {
  const value: LiveAmendmentsPushDto = {
    documentId: "d1",
    ids,
    amendments,
    gone: [],
    baseVersionId: "v1",
    ...overrides,
  };
  return JSON.stringify(value);
}

describe("amendmentPushTracker", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("answers ids from a push that came after their change", async () => {
    const tracker = amendmentPushTracker();
    tracker.change(change("a1"));
    tracker.push(push(["a1"], [dto("a1"), dto("t1", "submitted")]));
    await expect(tracker.read("d1", ["a1"], 0)).resolves.toEqual({
      amendments: [dto("a1"), dto("t1", "submitted")],
      gone: [],
      baseVersionId: "v1",
    });
  });

  it("never takes a push that came before the change it should answer", async () => {
    const tracker = amendmentPushTracker();
    tracker.change(change("a1"));
    tracker.push(push(["a1"], [dto("a1", "submitted")]));
    tracker.change(change("a1"));
    await expect(tracker.read("d1", ["a1"], 0)).resolves.toBeNull();
  });

  it("needs every id answered, and only for the same document", async () => {
    const tracker = amendmentPushTracker();
    tracker.change(change("a1"));
    tracker.change(change("a2"));
    tracker.push(push(["a1"], [dto("a1")]));
    await expect(tracker.read("d1", ["a1", "a2"], 0)).resolves.toBeNull();
    await expect(tracker.read("d2", ["a1"], 0)).resolves.toBeNull();
    // An amendment only linked in a push (a transactional) is not answered.
    tracker.push(push(["a1"], [dto("a1"), dto("a2")]));
    await expect(tracker.read("d1", ["a2"], 0)).resolves.toBeNull();
  });

  it("never answers an id it was told of no change of", async () => {
    const tracker = amendmentPushTracker();
    tracker.push(push(["a1"], [dto("a1")]));
    await expect(tracker.read("d1", ["a1"], 0)).resolves.toBeNull();
  });

  it("merges several pushes, the newer over the older, and keeps the gone ones", async () => {
    const tracker = amendmentPushTracker();
    tracker.change(change("a1"));
    tracker.change(change("a2"));
    tracker.push(push(["a1"], [dto("a1"), dto("t1", "submitted")]));
    tracker.push(push(["a2"], [dto("t1", "approved")], { gone: ["a2"] }));
    await expect(tracker.read("d1", ["a1", "a2"], 0)).resolves.toEqual({
      amendments: [dto("a1"), dto("t1", "approved")],
      gone: ["a2"],
      baseVersionId: "v1",
    });
  });

  it("gives up on pushes about different base texts", async () => {
    const tracker = amendmentPushTracker();
    tracker.change(change("a1"));
    tracker.change(change("a2"));
    tracker.push(push(["a1"], [dto("a1")]));
    tracker.push(push(["a2"], [dto("a2")], { baseVersionId: "v2" }));
    await expect(tracker.read("d1", ["a1", "a2"], 0)).resolves.toBeNull();
  });

  it("waits for a push still on its way, up to its limit", async () => {
    const tracker = amendmentPushTracker();
    tracker.change(change("a1"));
    const read = tracker.read("d1", ["a1"], 1_000);
    tracker.push(push(["a1"], [dto("a1")]));
    await expect(read).resolves.toEqual({
      amendments: [dto("a1")],
      gone: [],
      baseVersionId: "v1",
    });

    tracker.change(change("a2"));
    const late = tracker.read("d1", ["a2"], 1_000);
    vi.advanceTimersByTime(1_000);
    await expect(late).resolves.toBeNull();
  });

  // The server never sends, after a change, a push whose load began before
  // it (coalescedLoader drops that load), so the first one after the newer
  // change answers both.
  it("a newer change waits for the push after it, which answers the read", async () => {
    const tracker = amendmentPushTracker();
    tracker.change(change("a1"));
    const read = tracker.read("d1", ["a1"], 1_000);
    tracker.change(change("a1"));
    tracker.push(push(["a1"], [dto("a1", "approved")]));
    await expect(read).resolves.toEqual({
      amendments: [dto("a1", "approved")],
      gone: [],
      baseVersionId: "v1",
    });
  });

  it("forgets everything when the stream reopens, and ends the reads waiting", async () => {
    const tracker = amendmentPushTracker();
    tracker.change(change("a1"));
    tracker.push(push(["a1"], [dto("a1")]));
    tracker.change(change("a2"));
    const waiting = tracker.read("d1", ["a2"], 10_000);
    tracker.reset();
    await expect(waiting).resolves.toBeNull();
    await expect(tracker.read("d1", ["a1"], 0)).resolves.toBeNull();
  });

  it("drops malformed pushes", async () => {
    const tracker = amendmentPushTracker();
    tracker.change(change("a1"));
    tracker.push("{nope");
    tracker.push(JSON.stringify({ documentId: "d1", ids: ["a1"] }));
    await expect(tracker.read("d1", ["a1"], 0)).resolves.toBeNull();
  });
});
