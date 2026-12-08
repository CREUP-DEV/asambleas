import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import {
  DOCUMENT_NOT_PUBLISHED_REASON,
  DOCUMENT_WITHDRAWN_REASON,
} from "~~/shared/constants/errorReasons";
import type { DocumentStatus } from "~~/shared/constants/domain";
import { testActor } from "../../testing/actor";

// UXS-8 (user's decision of 2026-12-08): PUT .../live-state puts a document
// under debate only once it is public (published or postponed). Over a fake transaction: every
// select answers the next queued result, the upsert records what it
// writes. The locks and SQL themselves are the database's.
const state = vi.hoisted(() => ({
  selects: [] as unknown[][],
  /** How many selects were read. */
  reads: 0,
  written: [] as Record<string, unknown>[],
}));

vi.mock("h3", () => ({
  createError: (input: {
    statusCode: number;
    message: string;
    data?: unknown;
  }) => Object.assign(new Error(input.message), input),
}));
vi.mock("../../db", () => {
  /** A query builder: any chained call returns it, awaiting it reads. */
  const query = (): unknown => {
    const node: unknown = new Proxy(() => node, {
      get: (_target, prop) => {
        if (prop === "then") {
          return (resolve: (value: unknown) => void) => {
            state.reads++;
            resolve(state.selects.shift() ?? []);
          };
        }
        return () => node;
      },
    });
    return node;
  };
  const tx = {
    select: () => query(),
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        onConflictDoUpdate: async () => {
          state.written.push(values);
        },
      }),
    }),
  };
  return {
    db: {
      ...tx,
      transaction: (callback: (executor: typeof tx) => unknown) => callback(tx),
    },
  };
});
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));
vi.mock("../auth/rbac", () => ({
  getEffectivePermissions: vi.fn(),
  isAdmin: (name: string | null | undefined) => name === "Admin",
}));
vi.mock("./events", () => ({ recordEvent: vi.fn() }));
vi.mock("./agendaWrites", () => ({
  lockAssembly: vi.fn(async () => ({ id: "a1", status: "in_session" })),
}));
vi.mock("./documents", () => ({
  assemblySettings: vi.fn(),
  countVisibleAmendments: vi.fn(),
  loadDocumentSummaries: vi.fn(),
}));
vi.mock("./positionsPublication", () => ({ stampDebateStarted: vi.fn() }));
vi.mock("./sessionProgress", () => ({ applyOnScreenMarks: vi.fn() }));
vi.mock("./presenters", () => ({
  coPresentedBy: vi.fn(),
  withCoProponentIds: vi.fn(),
}));
vi.mock("./visibility", () => ({ canSeeDocument: vi.fn() }));

const { recordEvent } = await import("./events");
const { assertDocumentDebatable, updateLiveState } =
  await import("./assemblies");

const mesa = testActor({ permissions: [PERMISSION_KEYS.SESSION_MODERATE] });
const ASSEMBLY = "a1";

/** The live_state row as it is before the change. */
function liveRow(documentId: string | null, agendaItemId = "item") {
  return {
    assemblyId: ASSEMBLY,
    agendaItemId,
    documentId,
    amendmentId: null,
    amendmentBloc: null,
    amendmentBlocOptions: null,
    amendmentBlocPurpose: null,
    voteId: null,
    message: null,
    speakersVisible: false,
    recessStartedAt: null,
    recessUntil: null,
    speakingLimitSeconds: 180,
    updatedAt: new Date("2026-12-08T10:00:00Z"),
  };
}

/** Debates `doc` from a live state on `from`: what PUT sends for «Debatir». */
function debate(documentId: string) {
  return updateLiveState(
    mesa,
    ASSEMBLY,
    { agendaItemId: "item", documentId, amendmentId: null, voteId: null },
    { controlsProjection: true },
  );
}

beforeEach(() => {
  state.selects = [];
  state.reads = 0;
  state.written = [];
  vi.mocked(recordEvent).mockClear();
});

describe("assertDocumentDebatable", () => {
  it.each(["draft", "submitted"] as DocumentStatus[])(
    "refuses a %s document with 409 document_not_published",
    (status) => {
      expect(() => assertDocumentDebatable(status)).toThrow(
        expect.objectContaining({
          statusCode: 409,
          data: { reason: DOCUMENT_NOT_PUBLISHED_REASON },
        }),
      );
    },
  );

  it("refuses a withdrawn document with 409 document_withdrawn", () => {
    expect(() => assertDocumentDebatable("withdrawn")).toThrow(
      expect.objectContaining({
        statusCode: 409,
        data: { reason: DOCUMENT_WITHDRAWN_REASON },
      }),
    );
  });

  it.each(["published", "postponed"] as DocumentStatus[])(
    "lets a %s document be debated",
    (status) => {
      expect(() => assertDocumentDebatable(status)).not.toThrow();
    },
  );
});

describe("updateLiveState putting a document under debate", () => {
  it.each(["draft", "submitted"] as DocumentStatus[])(
    "refuses a %s document and writes nothing",
    async (status) => {
      state.selects = [[liveRow(null)], [{ agendaItemId: "item", status }]];
      await expect(debate("doc")).rejects.toMatchObject({
        statusCode: 409,
        data: { reason: DOCUMENT_NOT_PUBLISHED_REASON },
      });
      expect(state.written).toEqual([]);
      expect(recordEvent).not.toHaveBeenCalled();
    },
  );

  it("refuses a withdrawn document and writes nothing", async () => {
    state.selects = [
      [liveRow(null)],
      [{ agendaItemId: "item", status: "withdrawn" }],
    ];
    await expect(debate("doc")).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: DOCUMENT_WITHDRAWN_REASON },
    });
    expect(state.written).toEqual([]);
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it("refuses an amendment of a withdrawn document, reaching it", async () => {
    // A published amendment whose document was withdrawn afterwards.
    state.selects = [
      [liveRow(null)],
      [{ documentId: "doc", publishedAt: new Date("2026-12-01T10:00:00Z") }],
      [{ agendaItemId: "item", status: "withdrawn" }],
    ];
    await expect(
      updateLiveState(
        mesa,
        ASSEMBLY,
        { amendmentId: "amendment", voteId: null },
        { controlsProjection: true },
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: DOCUMENT_WITHDRAWN_REASON },
    });
    expect(state.written).toEqual([]);
  });

  it.each(["published", "postponed"] as DocumentStatus[])(
    "puts a %s document in debate",
    async (status) => {
      state.selects = [
        [liveRow(null)],
        [{ agendaItemId: "item", status }],
        [{ id: "item" }],
      ];
      await debate("doc");
      expect(state.written).toEqual([
        expect.objectContaining({ documentId: "doc", agendaItemId: "item" }),
      ]);
      expect(recordEvent).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ type: "live_changed" }),
      );
    },
  );

  it("refuses an unpublished document reached through another one in debate", async () => {
    state.selects = [
      [liveRow("published-doc")],
      [{ agendaItemId: "item", status: "submitted" }],
    ];
    await expect(debate("doc")).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: DOCUMENT_NOT_PUBLISHED_REASON },
    });
    expect(state.written).toEqual([]);
  });
});

describe("updateLiveState with an unpublished document already in debate", () => {
  // Put there before the rule: the document is never read again, so its
  // status is never asked.
  it("keeps it when «Debatir» is pressed again", async () => {
    state.selects = [[liveRow("doc")], [{ id: "item" }]];
    await debate("doc");
    // The live row, the agenda item and the answer: no document read.
    expect(state.reads).toBe(3);
    // Nothing changed: nothing written, nobody told.
    expect(state.written).toEqual([]);
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it("takes it out of the debate, keeping its item", async () => {
    state.selects = [[liveRow("doc")]];
    await updateLiveState(
      mesa,
      ASSEMBLY,
      { documentId: null, amendmentId: null, voteId: null },
      { controlsProjection: true },
    );
    expect(state.written).toEqual([
      expect.objectContaining({ documentId: null, agendaItemId: "item" }),
    ]);
  });

  it("ends the debate", async () => {
    state.selects = [[liveRow("doc")]];
    await updateLiveState(
      mesa,
      ASSEMBLY,
      { agendaItemId: null, documentId: null, amendmentId: null, voteId: null },
      { controlsProjection: true },
    );
    expect(state.written).toEqual([
      expect.objectContaining({ documentId: null, agendaItemId: null }),
    ]);
  });

  it("keeps it while the message changes", async () => {
    state.selects = [[liveRow("doc")]];
    await updateLiveState(
      mesa,
      ASSEMBLY,
      { message: "Pausa de cinco minutos" },
      { controlsProjection: true },
    );
    expect(state.written).toEqual([
      expect.objectContaining({
        documentId: "doc",
        message: "Pausa de cinco minutos",
      }),
    ]);
  });

  it("moves the debate to another item, off the document", async () => {
    state.selects = [[liveRow("doc")], [{ id: "other" }]];
    await updateLiveState(
      mesa,
      ASSEMBLY,
      {
        agendaItemId: "other",
        documentId: null,
        amendmentId: null,
        voteId: null,
      },
      { controlsProjection: true },
    );
    expect(state.written).toEqual([
      expect.objectContaining({ documentId: null, agendaItemId: "other" }),
    ]);
  });
});
