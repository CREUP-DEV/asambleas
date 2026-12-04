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
vi.mock("../core/logger", () => ({ logError: vi.fn() }));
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

const { isAmendmentPushEvent, subscribeToAmendmentPushes } =
  await import("./amendmentsPush");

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
});
