import { beforeEach, describe, expect, it, vi } from "vitest";
import { testActor } from "../../testing/actor";

/**
 * The `live_changed` events (and `speakers_visibility_changed`) each writer
 * of `live_state` records, pinned to the byte (ARQ-9): the payloads are
 * stored, and the activity reads them as they were written, so a change of
 * how the writers are built must leave every one as it is. Over a fake
 * transaction: every awaited query answers the next queued result, and the
 * row writes (`set`, `values`) are recorded. The locks and SQL themselves
 * are the database's.
 */
const state = vi.hoisted(() => ({
  results: [] as unknown[][],
  writes: [] as { kind: string; value: unknown }[],
}));

vi.mock("h3", () => ({
  createError: (input: { statusCode: number; message: string }) =>
    Object.assign(new Error(input.message), input),
  getRouterParam: vi.fn(),
}));
const fakeTx = vi.hoisted(() => {
  /** A query builder: any chained call returns it, awaiting it reads. */
  const query = (): unknown => {
    const node: unknown = new Proxy(() => node, {
      get: (_target, prop) => {
        if (prop === "then") {
          return (resolve: (value: unknown) => void) =>
            resolve(state.results.shift() ?? []);
        }
        if (prop === "set" || prop === "values") {
          return (value: unknown) => {
            state.writes.push({ kind: prop, value });
            return node;
          };
        }
        return () => node;
      },
    });
    return node;
  };
  return {
    select: () => query(),
    update: () => query(),
    insert: () => query(),
    delete: () => query(),
    execute: () => query(),
  };
});
vi.mock("../../db", () => ({
  db: {
    ...fakeTx,
    transaction: (callback: (tx: typeof fakeTx) => unknown) => callback(fakeTx),
  },
}));
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));
vi.mock("../auth/rbac", () => ({
  getEffectivePermissions: vi.fn(),
  isAdmin: (name: string | null | undefined) => name === "Admin",
}));
vi.mock("./events", () => ({ recordEvent: vi.fn() }));
vi.mock("./positionsPublication", () => ({ stampDebateStarted: vi.fn() }));
vi.mock("./sessionProgress", () => ({ applyOnScreenMarks: vi.fn() }));
vi.mock("../live/scroll", () => ({ endLiveTally: vi.fn() }));

const { recordEvent } = await import("./events");
const { applyOnScreenMarks } = await import("./sessionProgress");
const { stampDebateStarted } = await import("./positionsPublication");
const { endRecess, updateLiveState } = await import("./assemblies");
const { pointLiveVote, projectItemVote, clearLiveVote } =
  await import("./documents");
const { removeAutoItem } = await import("./agendaWrites");
const { closeSpeakingTurns } = await import("./speakers");

const actor = testActor({});
const A = "a1";
type Tx = Parameters<typeof pointLiveVote>[0];
const tx = fakeTx as unknown as Tx;

/** The events recorded, without the actor, as stored (JSON). */
function recorded(): string[] {
  return vi.mocked(recordEvent).mock.calls.map(([, event]) => {
    const { actor: _actor, ...rest } = event as { actor: unknown };
    return JSON.stringify(rest);
  });
}

/** A row write as JSON, an SQL value as its text ("sql:now()"). */
function written(write: unknown): string {
  return JSON.stringify(write, (_key, value: unknown) =>
    value && typeof value === "object" && "queryChunks" in value
      ? `sql:${(value as { queryChunks: { value: string[] }[] }).queryChunks
          .map((chunk) => chunk.value.join(""))
          .join("")}`
      : value,
  );
}

/** The pointer columns of a live_state row. */
const pointer = (over: Record<string, unknown> = {}) => ({
  agendaItemId: "item",
  documentId: "doc",
  amendmentId: "am",
  amendmentBloc: null,
  amendmentBlocOptions: null,
  amendmentBlocPurpose: null,
  voteId: "v0",
  ...over,
});

beforeEach(() => {
  state.results = [];
  state.writes = [];
  vi.mocked(recordEvent).mockClear();
  vi.mocked(applyOnScreenMarks).mockClear();
  vi.mocked(stampDebateStarted).mockClear();
});

describe("live_changed payloads (ARQ-9)", () => {
  it("of a vote taking the screen to another document", async () => {
    state.results = [[{ status: "in_session", settings: {} }], [pointer()], []];
    await pointLiveVote(tx, {
      assemblyId: A,
      voteId: "v1",
      actor,
      subject: { documentId: "doc2", agendaItemId: "item2", amendmentId: null },
    });
    expect(recorded()).toEqual([
      '{"assemblyId":"a1","entityType":"live","entityId":"a1","type":"live_changed","payload":{"changed":["agendaItemId","documentId","amendmentId","voteId"],"agendaItemId":"item2","documentId":"doc2","amendmentId":null,"amendmentBloc":null,"amendmentBlocOptions":null,"amendmentBlocPurpose":null,"voteId":"v1"}}',
    ]);
    expect(state.writes.map(written)).toMatchInlineSnapshot(`
      [
        "{"kind":"set","value":{"agendaItemId":"item2","documentId":"doc2","amendmentId":null,"amendmentBloc":null,"amendmentBlocOptions":null,"amendmentBlocPurpose":null,"voteId":"v1","updatedByUserId":"uuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu","updatedAt":"sql:now()"}}",
      ]
    `);
    expect(applyOnScreenMarks).toHaveBeenCalledTimes(1);
    expect(stampDebateStarted).toHaveBeenCalledTimes(1);
  });

  it("of a vote on the item on screen, and of one taken off", async () => {
    state.results = [
      [{ status: "in_session", settings: {} }],
      [pointer({ amendmentBloc: ["x", "y"] })],
      [],
      [{ status: "in_session", settings: {} }],
      [pointer({ voteId: "v2" })],
      [],
    ];
    await projectItemVote(tx, {
      assemblyId: A,
      voteId: "v2",
      agendaItemId: "item",
      actor,
    });
    await clearLiveVote(tx, { assemblyId: A, voteId: "v2", actor });
    expect(recorded()).toEqual([
      '{"assemblyId":"a1","entityType":"live","entityId":"a1","type":"live_changed","payload":{"changed":["amendmentBloc","voteId"],"agendaItemId":"item","documentId":"doc","amendmentId":"am","amendmentBloc":null,"amendmentBlocOptions":null,"amendmentBlocPurpose":null,"voteId":"v2"}}',
      '{"assemblyId":"a1","entityType":"live","entityId":"a1","type":"live_changed","payload":{"changed":["voteId"],"agendaItemId":"item","documentId":"doc","amendmentId":"am","amendmentBloc":null,"amendmentBlocOptions":null,"amendmentBlocPurpose":null,"voteId":null}}',
    ]);
    expect(state.writes.map(written)).toMatchInlineSnapshot(`
      [
        "{"kind":"set","value":{"agendaItemId":"item","documentId":"doc","amendmentId":"am","amendmentBloc":null,"amendmentBlocOptions":null,"amendmentBlocPurpose":null,"voteId":"v2","updatedByUserId":"uuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu","updatedAt":"sql:now()"}}",
        "{"kind":"set","value":{"agendaItemId":"item","documentId":"doc","amendmentId":"am","amendmentBloc":null,"amendmentBlocOptions":null,"amendmentBlocPurpose":null,"voteId":null,"updatedByUserId":"uuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu","updatedAt":"sql:now()"}}",
      ]
    `);
    // Neither moves the item or the document: no debate starts.
    expect(stampDebateStarted).not.toHaveBeenCalled();
  });

  it("of the end of a recess, and none without one", async () => {
    state.results = [[{ assemblyId: A }], []];
    await endRecess(tx, A, actor);
    await endRecess(tx, A, actor);
    expect(recorded()).toEqual([
      '{"assemblyId":"a1","entityType":"live","entityId":"a1","type":"live_changed","payload":{"changed":["recess"],"recess":false}}',
    ]);
    expect(written(state.writes[0])).toBe(
      '{"kind":"set","value":{"recessStartedAt":null,"recessUntil":null,"updatedAt":"sql:now()"}}',
    );
  });

  it("of an item deleted from under the screen", async () => {
    state.results = [
      [],
      [
        {
          agendaItemId: "child",
          documentId: "doc",
          amendmentId: null,
          voteId: "v3",
        },
      ],
      [],
      [],
    ];
    await removeAutoItem(tx, {
      assemblyId: A,
      item: { id: "child", parentId: "parent", title: "Punto" },
      documentId: "doc",
      actor,
    });
    expect(state.writes.map(written)).toMatchInlineSnapshot(`
      [
        "{"kind":"set","value":{"agendaItemId":"parent"}}",
        "{"kind":"set","value":{"agendaItemId":"parent","updatedByUserId":"uuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu","updatedAt":"sql:now()"}}",
      ]
    `);
    expect(recorded()[0]).toBe(
      '{"assemblyId":"a1","entityType":"live","entityId":"a1","type":"live_changed","payload":{"changed":["agendaItemId"],"agendaItemId":"parent","documentId":"doc","amendmentId":null,"voteId":"v3"}}',
    );
  });

  it("of the turns hidden when the assembly closes", async () => {
    state.results = [
      [],
      [],
      [{ ...pointer({ amendmentId: null }), speakersVisible: false }],
    ];
    await closeSpeakingTurns(tx, A, actor);
    expect(recorded()).toEqual([
      '{"assemblyId":"a1","entityType":"live","entityId":"a1","type":"live_changed","payload":{"changed":["speakersVisible"],"agendaItemId":"item","documentId":"doc","amendmentId":null,"voteId":"v0","speakersVisible":false}}',
      '{"assemblyId":"a1","entityType":"speakers","entityId":"a1","type":"speakers_visibility_changed","payload":{"visible":false,"reason":"assembly_closed"}}',
    ]);
    expect(written(state.writes.at(-1))).toBe(
      '{"kind":"set","value":{"speakersVisible":false,"updatedByUserId":"' +
        actor.user.id +
        '"}}',
    );
  });

  it("of the Mesa's PUT, with the room's own fields", async () => {
    const row = {
      assemblyId: A,
      ...pointer({ amendmentId: null, voteId: null }),
      message: null,
      speakersVisible: false,
      // A recess under way: it keeps when it started.
      recessStartedAt: new Date("2026-12-08T10:30:00Z"),
      recessUntil: null,
      speakingLimitSeconds: 180,
      updatedAt: new Date("2026-12-08T10:00:00Z"),
    };
    state.results = [
      [{ id: A, status: "in_session" }],
      [row],
      [],
      [{ state: row, documentTitle: null, agendaTitle: null }],
    ];
    await updateLiveState(
      actor,
      A,
      {
        message: "Pausa",
        speakersVisible: true,
        recess: { until: "2026-12-08T11:00:00.000Z" },
        speakingLimitSeconds: 120,
      },
      { controlsProjection: true },
    ).catch(() => undefined);
    expect(state.writes.map(written)).toMatchInlineSnapshot(`
      [
        "{"kind":"values","value":{"assemblyId":"a1","agendaItemId":"item","documentId":"doc","amendmentId":null,"amendmentBloc":null,"amendmentBlocOptions":null,"amendmentBlocPurpose":null,"voteId":null,"message":"Pausa","speakersVisible":true,"recessStartedAt":"2026-12-08T10:30:00.000Z","recessUntil":"2026-12-08T11:00:00.000Z","speakingLimitSeconds":120,"updatedByUserId":"uuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu","updatedAt":"sql:now()"}}",
      ]
    `);
    const events = recorded();
    expect(events.slice(0, 2)).toEqual([
      '{"assemblyId":"a1","entityType":"live","entityId":"a1","type":"live_changed","payload":{"changed":["message","speakersVisible","recess","speakingLimitSeconds"],"agendaItemId":"item","documentId":"doc","amendmentId":null,"amendmentBloc":null,"voteId":null,"speakersVisible":true,"recess":true,"speakingLimitSeconds":120}}',
      '{"assemblyId":"a1","entityType":"speakers","entityId":"a1","type":"speakers_visibility_changed","payload":{"visible":true}}',
    ]);
  });

  it("of the Mesa's PUT putting a bloc of alternatives on screen", async () => {
    const row = {
      assemblyId: A,
      ...pointer({ amendmentId: null, voteId: null }),
      message: null,
      speakersVisible: false,
      recessStartedAt: null,
      recessUntil: null,
      speakingLimitSeconds: 180,
      updatedAt: new Date("2026-12-08T10:00:00Z"),
    };
    const published = new Date("2026-12-01T10:00:00Z");
    state.results = [
      [{ id: A, status: "in_session" }],
      [row],
      [
        { documentId: "doc", publishedAt: published },
        { documentId: "doc", publishedAt: published },
      ],
      [],
      [{ state: row, documentTitle: null, agendaTitle: null }],
    ];
    await updateLiveState(
      actor,
      A,
      { amendmentBloc: ["x", "y"], amendmentBlocOptions: [["x"], ["y"]] },
      { controlsProjection: true },
    ).catch(() => undefined);
    expect(recorded()[0]).toBe(
      '{"assemblyId":"a1","entityType":"live","entityId":"a1","type":"live_changed","payload":{"changed":["amendmentBloc","amendmentBlocOptions"],"agendaItemId":"item","documentId":"doc","amendmentId":null,"amendmentBloc":["x","y"],"amendmentBlocOptions":[["x"],["y"]],"voteId":null,"speakersVisible":false,"recess":false}}',
    );
  });
});
