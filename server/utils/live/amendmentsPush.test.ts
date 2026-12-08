import { afterEach, describe, expect, it, vi } from "vitest";
import type { LiveAmendmentsPushDto } from "~~/shared/types/api";
import type { Actor } from "../domain/actor";
import type { LiveMessage } from "../domain/events";

const hubListeners = new Map<string, Set<(message: LiveMessage) => void>>();

vi.mock("./hub", () => ({
  subscribeToAssembly: (
    assemblyId: string,
    listener: (message: LiveMessage) => void,
  ) => {
    let set = hubListeners.get(assemblyId);
    if (!set) {
      set = new Set();
      hubListeners.set(assemblyId, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  },
}));
vi.mock("./liveState", () => ({ loadPublicLiveState: vi.fn() }));
vi.mock("../core/logger", () => ({ logError: vi.fn(), logWarn: vi.fn() }));
vi.mock("../../db/schema", () => ({
  assemblies: { id: "assemblies.id" },
  documents: { id: "documents.id" },
}));
vi.mock("../../db", () => ({
  db: {
    query: {
      assemblies: { findFirst: async () => ({ id: "as1" }) },
      documents: {
        findFirst: async () => ({ id: "d1", assemblyId: "as1" }),
      },
    },
  },
}));
vi.mock("../domain/documents", () => ({ loadMilestones: async () => ({}) }));
vi.mock("../domain/executiveMembers", () => ({
  loadAnswersOnValidation: async () => false,
}));
vi.mock("../domain/presenters", () => ({
  loadCoProponentIds: async () => new Map(),
}));
/** Readers named "blind" may not see the document. */
vi.mock("../domain/visibility", () => ({
  canSeeDocument: (actor: Actor) => actor.user.id !== "blind",
}));
/** An audience reaches the users it names. */
vi.mock("./audienceFilter", () => ({
  liveMessageReaches: (actor: Actor, message: LiveMessage) =>
    !message.audience || message.audience.userIds.includes(actor.user.id),
}));

const loadAmendmentsByIds = vi.fn(
  async (_documentId: string, ids: string[]) => ({ loaded: ids }),
);
vi.mock("../domain/amendments", () => ({
  buildDocumentAmendmentContext: (actor: Actor) => ({ actor }),
  loadAmendmentsByIds: (documentId: string, ids: string[]) =>
    loadAmendmentsByIds(documentId, ids),
  // Each reader's answer names it, so a test tells them apart.
  projectAmendmentsByIds: (
    ctx: { actor: Actor },
    _data: unknown,
    ids: string[],
  ) => ({
    amendments: ids.map((id) => ({ id, reader: ctx.actor.user.id })),
    gone: [],
    baseVersionId: "v1",
  }),
}));

const {
  isAmendmentPushEvent,
  PUSH_BATCH,
  SLOW_PUSH_MS,
  subscribeToAmendmentPushes,
} = await import("./amendmentsPush");
const { logWarn } = await import("../core/logger");

function actor(id: string): Actor {
  return { user: { id } } as unknown as Actor;
}

function event(id: string, overrides: Partial<LiveMessage> = {}): LiveMessage {
  return {
    assemblyId: "as1",
    entityType: "amendment",
    entityId: id,
    type: "amendment_approved",
    documentId: "d1",
    ...overrides,
  };
}

function emit(message: LiveMessage): void {
  for (const listener of hubListeners.get(message.assemblyId) ?? []) {
    listener(message);
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

afterEach(() => {
  loadAmendmentsByIds.mockClear();
});

describe("isAmendmentPushEvent", () => {
  it("asks for a push for the events whose amendments the room reads alone", () => {
    expect(isAmendmentPushEvent(event("a1"))).toBe(true);
    expect(
      isAmendmentPushEvent(event("a1", { type: "position_changed" })),
    ).toBe(true);
    expect(
      isAmendmentPushEvent(event("a1", { type: "amendment_published" })),
    ).toBe(false);
    expect(isAmendmentPushEvent(event("a1", { documentId: undefined }))).toBe(
      false,
    );
    expect(
      isAmendmentPushEvent(
        event("v1", { entityType: "vote", type: "vote_recorded" }),
      ),
    ).toBe(false);
  });
});

describe("subscribeToAmendmentPushes", () => {
  it("loads once for every stream and answers each as its reader", async () => {
    const got: Record<string, LiveAmendmentsPushDto[]> = { r1: [], r2: [] };
    const offs = ["r1", "r2"].map((id) =>
      subscribeToAmendmentPushes("as1", actor(id), (push) =>
        got[id]!.push(push),
      ),
    );
    emit(event("a1"));
    await settle();
    expect(loadAmendmentsByIds).toHaveBeenCalledTimes(1);
    expect(got.r1).toEqual([
      {
        documentId: "d1",
        ids: ["a1"],
        amendments: [{ id: "a1", reader: "r1" }],
        gone: [],
        baseVersionId: "v1",
      },
    ]);
    expect(got.r2![0]!.amendments).toEqual([{ id: "a1", reader: "r2" }]);
    for (const off of offs) off();
  });

  it("answers a stream only for the events it was told of", async () => {
    const got: Record<string, LiveAmendmentsPushDto[]> = { r1: [], r2: [] };
    const offs = ["r1", "r2"].map((id) =>
      subscribeToAmendmentPushes("as1", actor(id), (push) =>
        got[id]!.push(push),
      ),
    );
    emit(event("a1"));
    emit(
      event("t1", {
        type: "acceptance_recorded",
        audience: { userIds: ["r2"], memberIds: [] },
      }),
    );
    await settle();
    expect(got.r1!.at(-1)!.ids).toEqual(["a1"]);
    expect(got.r2!.at(-1)!.ids).toEqual(["a1", "t1"]);
    for (const off of offs) off();
  });

  it("loads again with every id when one comes while it loads, and delivers once", async () => {
    let release!: () => void;
    loadAmendmentsByIds.mockImplementationOnce(
      (_documentId, ids) =>
        new Promise((resolve) => {
          release = () => resolve({ loaded: ids });
        }),
    );
    const got: LiveAmendmentsPushDto[] = [];
    const off = subscribeToAmendmentPushes("as1", actor("r1"), (push) =>
      got.push(push),
    );
    emit(event("a1"));
    await settle();
    emit(event("a2", { type: "amendment_lapsed" }));
    release();
    await settle();
    expect(loadAmendmentsByIds).toHaveBeenCalledTimes(2);
    expect(loadAmendmentsByIds.mock.calls[1]![1]).toEqual(["a1", "a2"]);
    expect(got).toHaveLength(1);
    expect(got[0]!.ids).toEqual(["a1", "a2"]);

    // Delivered ids are not asked again.
    emit(event("a3"));
    await settle();
    expect(loadAmendmentsByIds.mock.calls[2]![1]).toEqual(["a3"]);
    off();
  });

  it("sends nothing to a reader that may not see the document, nor after a failed load", async () => {
    const got: LiveAmendmentsPushDto[] = [];
    const blind = subscribeToAmendmentPushes("as1", actor("blind"), (push) =>
      got.push(push),
    );
    emit(event("a1"));
    await settle();
    expect(got).toEqual([]);
    blind();

    const seen: LiveAmendmentsPushDto[] = [];
    const off = subscribeToAmendmentPushes("as1", actor("r1"), (push) =>
      seen.push(push),
    );
    loadAmendmentsByIds.mockRejectedValueOnce(new Error("down"));
    emit(event("a1"));
    await settle();
    expect(seen).toEqual([]);
    // The failed ids are not carried into the next push.
    emit(event("a2"));
    await settle();
    expect(seen.at(-1)!.ids).toEqual(["a2"]);
    off();
  });

  it("sends nothing over the partial reads' limit (a bloc), which the page reads whole", async () => {
    const got: LiveAmendmentsPushDto[] = [];
    const off = subscribeToAmendmentPushes("as1", actor("r1"), (push) =>
      got.push(push),
    );
    for (let i = 0; i <= 20; i += 1) emit(event(`b${i}`));
    await settle();
    expect(got).toEqual([]);
    // Nothing loaded either, when every stream was told of all of them.
    expect(
      loadAmendmentsByIds.mock.calls.some((call) => call[1].length > 20),
    ).toBe(false);
    // And the ids are not carried into the next push.
    emit(event("a9"));
    await settle();
    expect(got.at(-1)!.ids).toEqual(["a9"]);
    off();
  });

  it("stops listening to the assembly when its last stream closes", async () => {
    const off = subscribeToAmendmentPushes("as1", actor("r1"), () => {});
    expect(hubListeners.get("as1")?.size).toBe(1);
    off();
    expect(hubListeners.get("as1")?.size ?? 0).toBe(0);
    emit(event("a1"));
    await settle();
    expect(loadAmendmentsByIds).not.toHaveBeenCalled();
  });

  /** The reader the mocked load names in an answer (not part of the DTO). */
  function readerOf(amendment: unknown): string {
    return (amendment as { reader: string }).reader;
  }

  /** Until every pending setImmediate and microtask has run. */
  async function drain(): Promise<void> {
    for (let i = 0; i < 10; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      await settle();
    }
  }

  it("answers a full room a batch at a time, never a stream closed meanwhile", async () => {
    const count = PUSH_BATCH * 2 + 3;
    const got: string[] = [];
    const offs = Array.from({ length: count }, (_, i) =>
      subscribeToAmendmentPushes("as1", actor(`r${i}`), (push) => {
        got.push(readerOf(push.amendments[0]));
      }),
    );
    emit(event("a1"));
    await settle();
    // The first batch, then the process is let go before the next one.
    expect(got).toHaveLength(PUSH_BATCH);
    // A stream of a later batch closes while the push waits.
    offs[PUSH_BATCH + 1]!();
    await drain();
    expect(got).toHaveLength(count - 1);
    expect(got).not.toContain(`r${PUSH_BATCH + 1}`);
    expect(got[0]).toBe("r0");
    expect(got.at(-1)).toBe(`r${count - 1}`);
    for (const off of offs) off();
  });

  it("loads the document again only once a push has reached every stream", async () => {
    const pushes: { reader: string; ids: string[] }[] = [];
    const offs = Array.from({ length: PUSH_BATCH + 1 }, (_, i) =>
      subscribeToAmendmentPushes("as1", actor(`r${i}`), (push) => {
        pushes.push({
          reader: readerOf(push.amendments[0]),
          ids: push.ids,
        });
      }),
    );
    emit(event("a1"));
    await settle();
    // Mid-push: a new event waits for it to end.
    emit(event("a2"));
    await settle();
    expect(loadAmendmentsByIds).toHaveBeenCalledTimes(1);
    await drain();
    expect(loadAmendmentsByIds).toHaveBeenCalledTimes(2);
    // The last stream got the first push before the second one.
    const last = pushes.filter((entry) => entry.reader === `r${PUSH_BATCH}`);
    expect(last.map((entry) => entry.ids)).toEqual([["a1"], ["a2"]]);
    for (const off of offs) off();
  });

  it("stops a push when one of its ids changes again mid-push, and the next load answers the rest", async () => {
    const pushes: { reader: string; ids: string[]; load: number }[] = [];
    const offs = Array.from({ length: PUSH_BATCH + 1 }, (_, i) =>
      subscribeToAmendmentPushes("as1", actor(`r${i}`), (push) => {
        pushes.push({
          reader: readerOf(push.amendments[0]),
          ids: [...push.ids].sort(),
          load: loadAmendmentsByIds.mock.calls.length,
        });
      }),
    );
    try {
      emit(event("a1"));
      emit(event("b1"));
      await settle();
      const firstLoad = loadAmendmentsByIds.mock.calls.length;
      expect(pushes).toHaveLength(PUSH_BATCH);
      expect(pushes.every((entry) => entry.load === firstLoad)).toBe(true);
      // Mid-push: a newer event for a1, which every stream is told of now.
      emit(event("a1", { type: "amendment_lapsed" }));
      await drain();
      expect(loadAmendmentsByIds).toHaveBeenCalledTimes(firstLoad + 1);
      expect([...loadAmendmentsByIds.mock.calls.at(-1)![1]].sort()).toEqual([
        "a1",
        "b1",
      ]);
      // The stream past the pause never got the first load's answer.
      const last = pushes.filter((entry) => entry.reader === `r${PUSH_BATCH}`);
      expect(last).toEqual([
        { reader: `r${PUSH_BATCH}`, ids: ["a1", "b1"], load: firstLoad + 1 },
      ]);
      // The first ones got both, the newer last.
      const first = pushes.filter((entry) => entry.reader === "r0");
      expect(first.map((entry) => entry.load)).toEqual([
        firstLoad,
        firstLoad + 1,
      ]);
    } finally {
      for (const off of offs) off();
    }
  });

  it("logs a push that kept the process busy, with its streams and bytes", async () => {
    vi.mocked(logWarn).mockClear();
    let now = 0;
    const clock = vi
      .spyOn(performance, "now")
      .mockImplementation(() => (now += 2 * SLOW_PUSH_MS));
    try {
      const off = subscribeToAmendmentPushes("as1", actor("r1"), () => 1234);
      emit(event("a1"));
      await drain();
      expect(logWarn).toHaveBeenCalledWith(
        "live.amendments",
        expect.objectContaining({
          outcome: "slow_push",
          streams: 1,
          answered: 1,
          bytes: 1234,
        }),
      );
      off();
    } finally {
      clock.mockRestore();
    }
  });
});
