import { describe, expect, it, vi } from "vitest";

vi.mock("h3", () => ({
  createError: (input: {
    statusCode: number;
    message: string;
    data?: unknown;
  }) => Object.assign(new Error(input.message), input),
  getRouterParam: vi.fn(),
}));
vi.mock("../../db", () => ({ db: {} }));
// visibility.ts takes the predicates from ./actorRules, which actor.ts
// re-exports: one set of mocks serves both.
const actorRules = vi.hoisted(() => ({
  actsFor: vi.fn(),
  canManageAssemblies: vi.fn(),
  canManageDocuments: vi.fn(),
  canModerate: vi.fn(),
  canRecordResults: vi.fn(),
  canReviewAmendments: vi.fn(),
}));
vi.mock("./actorRules", () => actorRules);
vi.mock("./actor", () => ({
  ...actorRules,
  requireActor: vi.fn(),
}));
vi.mock("./events", () => ({ recordEvent: vi.fn() }));
vi.mock("./resolvers", () => ({
  resolveAgendaItem: vi.fn(),
  resolveAssembly: vi.fn(),
  resolveDocument: vi.fn(),
}));

const {
  assemblySettings,
  assertStatusChange,
  deleteBlocker,
  documentCapabilities,
  groupDocumentFiles,
  isExpectedDocument,
  PDF_URL_PREFIX,
  presentationClosed,
  presentationItemAfterMove,
  requirePresentationChangeOpen,
  recordFinalVote,
  requireNotOthersAutoItem,
  finalVoteConsolidation,
  finalVoteMajority,
  toDocumentSummaryDto,
  toVersionDto,
} = await import("./documents");
const { consolidateApproved } =
  await import("../../../shared/utils/content/passages");
const { db: stubDb } = await import("../../db");
const actorHelpers = await import("./actor");
const { assemblies, headcounts } = await import("../../db/schema");
const { DEFAULT_ASSEMBLY_SETTINGS } =
  await import("../../../shared/constants/domain");

type DocumentRow = Parameters<typeof assertStatusChange>[0];
type CapabilityActor = Parameters<typeof documentCapabilities>[0];
type PresentedRow = Parameters<typeof documentCapabilities>[2];
type NextStatus = Parameters<typeof assertStatusChange>[1];

const at = new Date("2026-11-01T10:00:00Z");

function doc(overrides: Partial<Record<keyof DocumentRow, unknown>>) {
  return {
    status: "draft",
    finalVoteId: null,
    publishedAt: null,
    baseVersionId: null,
    submittedAt: null,
    ...overrides,
  } as DocumentRow;
}

/** "ok" when the change is allowed, otherwise the HTTP status it answers. */
function outcome(document: DocumentRow, next: NextStatus): "ok" | number {
  try {
    assertStatusChange(document, next);
    return "ok";
  } catch (error) {
    return (error as { statusCode: number }).statusCode;
  }
}

describe("deleteBlocker", () => {
  it("deletes a document never published, with or without amendments", () => {
    for (const status of ["draft", "submitted", "withdrawn"]) {
      expect(deleteBlocker(doc({ status }), false)).toBeNull();
    }
  });

  it("deletes a published text only while it has no amendments", () => {
    const published = [
      doc({ status: "published", publishedAt: at, baseVersionId: "b1" }),
      doc({ status: "withdrawn", publishedAt: at, baseVersionId: "b1" }),
      doc({ status: "postponed", publishedAt: at, baseVersionId: "b1" }),
      // A PDF document is published without a base version.
      doc({ status: "published", publishedAt: at }),
    ];
    for (const document of published) {
      expect(deleteBlocker(document, false)).toBeNull();
      expect(deleteBlocker(document, true)).toMatch(/retíralo/);
    }
  });

  it("never deletes a document with a final vote", () => {
    const voted = doc({
      status: "published",
      publishedAt: at,
      baseVersionId: "b1",
      finalVoteId: "v1",
    });
    expect(deleteBlocker(voted, false)).toMatch(/anula la votación final/);
  });
});

describe("assertStatusChange", () => {
  it("withdraws only presented or public documents without a final vote", () => {
    expect(outcome(doc({ status: "draft" }), "withdrawn")).toBe(409);
    for (const status of ["submitted", "published", "postponed"]) {
      expect(outcome(doc({ status, submittedAt: at }), "withdrawn")).toBe("ok");
    }
    expect(outcome(doc({ status: "withdrawn" }), "withdrawn")).toBe("ok");
    expect(
      outcome(
        doc({ status: "published", publishedAt: at, finalVoteId: "v1" }),
        "withdrawn",
      ),
    ).toBe(409);
  });

  it("restores a withdrawn submission, never a draft or a published text", () => {
    expect(
      outcome(doc({ status: "withdrawn", submittedAt: at }), "submitted"),
    ).toBe("ok");
    expect(outcome(doc({ status: "withdrawn" }), "submitted")).toBe(409);
    expect(
      outcome(
        doc({ status: "withdrawn", submittedAt: at, publishedAt: at }),
        "submitted",
      ),
    ).toBe(409);
    expect(
      outcome(
        doc({ status: "withdrawn", submittedAt: at, baseVersionId: "b1" }),
        "submitted",
      ),
    ).toBe(409);
    expect(outcome(doc({ status: "draft" }), "submitted")).toBe(409);
    expect(
      outcome(doc({ status: "postponed", publishedAt: at }), "submitted"),
    ).toBe(409);
  });

  it("postpones only published documents", () => {
    expect(
      outcome(doc({ status: "published", publishedAt: at }), "postponed"),
    ).toBe("ok");
    expect(
      outcome(doc({ status: "submitted", submittedAt: at }), "postponed"),
    ).toBe(409);
  });

  it("refuses statuses that are not set through this endpoint", () => {
    expect(
      outcome(
        doc({ status: "submitted", submittedAt: at }),
        "published" as NextStatus,
      ),
    ).toBe(422);
  });
});

describe("requireNotOthersAutoItem", () => {
  it("refuses the automatic sub-item of another document, for anyone", () => {
    expect(() =>
      requireNotOthersAutoItem({ generatedForDocumentId: "d1" }, "d2"),
    ).toThrow(expect.objectContaining({ statusCode: 422 }));
    // Creating a document: no automatic sub-item is its own yet.
    expect(() =>
      requireNotOthersAutoItem({ generatedForDocumentId: "d1" }, null),
    ).toThrow(expect.objectContaining({ data: { reason: "auto_item" } }));
  });

  it("lets a document into an ordinary item or back into its own", () => {
    expect(() =>
      requireNotOthersAutoItem({ generatedForDocumentId: null }, "d1"),
    ).not.toThrow();
    expect(() =>
      requireNotOthersAutoItem({ generatedForDocumentId: "d1" }, "d1"),
    ).not.toThrow();
  });
});

describe("presentationClosed", () => {
  const milestones = { documents_close: new Date("2026-11-02T10:00:00Z") };
  const after = new Date("2026-11-03T10:00:00Z");
  const open = { acceptsSubmissions: true, generatedForDocumentId: null };
  const reserved = { acceptsSubmissions: false, generatedForDocumentId: null };
  // The automatic sub-item of a document presented under an item that
  // accepts submissions: it takes none itself.
  const automatic = { acceptsSubmissions: false, generatedForDocumentId: "d1" };

  it("reopens presentation after a correction request, past the deadline", () => {
    expect(
      presentationClosed(
        { kind: "resolution", dueAt: null, correctionRequestedAt: at },
        open,
        milestones,
        after,
      ),
    ).toBe(false);
  });

  it("follows documents_close for documents members chose to present", () => {
    expect(
      presentationClosed(
        { kind: "resolution", dueAt: null, correctionRequestedAt: null },
        open,
        milestones,
        at,
      ),
    ).toBe(false);
    expect(
      presentationClosed(
        { kind: "resolution", dueAt: null, correctionRequestedAt: null },
        open,
        milestones,
        after,
      ),
    ).toBe(true);
  });

  it("lets an expected document be presented after documents_close", () => {
    expect(
      presentationClosed(
        { kind: "resolution", dueAt: at, correctionRequestedAt: null },
        open,
        milestones,
        after,
      ),
    ).toBe(false);
  });

  it("treats documents under items closed to members as expected", () => {
    // Only a manager could have created it, say a CEA report with no
    // internal deadline: its area must still be able to present it.
    expect(isExpectedDocument({ dueAt: null }, reserved)).toBe(true);
    expect(
      presentationClosed(
        { kind: "resolution", dueAt: null, correctionRequestedAt: null },
        reserved,
        milestones,
        after,
      ),
    ).toBe(false);
    expect(isExpectedDocument({ dueAt: null }, open)).toBe(false);
  });

  it("never treats a document in an automatic sub-item as expected", () => {
    // A member presented it under a container: documents_close binds it,
    // although its own sub-item takes no submissions.
    expect(isExpectedDocument({ dueAt: null }, automatic)).toBe(false);
    expect(
      presentationClosed(
        { kind: "resolution", dueAt: null, correctionRequestedAt: null },
        automatic,
        milestones,
        at,
      ),
    ).toBe(false);
    expect(
      presentationClosed(
        { kind: "resolution", dueAt: null, correctionRequestedAt: null },
        automatic,
        milestones,
        after,
      ),
    ).toBe(true);
  });

  it("keeps the internal deadline of a document in an automatic sub-item", () => {
    // The Secretaría added it there with a deadline of its own.
    expect(isExpectedDocument({ dueAt: at }, automatic)).toBe(true);
    expect(
      presentationClosed(
        { kind: "resolution", dueAt: at, correctionRequestedAt: null },
        automatic,
        milestones,
        after,
      ),
    ).toBe(false);
  });

  it("follows each kind's own deadline (presentationDeadlinePassed)", () => {
    const calendar = {
      documents_close: new Date("2026-11-02T10:00:00Z"),
      reports_close: new Date("2026-11-04T10:00:00Z"),
      candidacies_close: new Date("2026-11-05T10:00:00Z"),
    };
    // Past documents_close, before candidacies_close: a candidacy still goes.
    expect(
      presentationClosed(
        { kind: "candidacy", dueAt: null, correctionRequestedAt: null },
        open,
        calendar,
        after,
      ),
    ).toBe(false);
    // A report never closes: past reports_close it only reads late.
    expect(
      presentationClosed(
        { kind: "report", dueAt: null, correctionRequestedAt: null },
        open,
        calendar,
        new Date("2026-11-06T10:00:00Z"),
      ),
    ).toBe(false);
  });
});

describe("requirePresentationChangeOpen", () => {
  const calendar = {
    documents_close: new Date("2026-11-02T10:00:00Z"),
    candidacies_close: new Date("2026-11-05T10:00:00Z"),
  };
  // Past documents_close, before candidacies_close.
  const between = new Date("2026-11-03T10:00:00Z");
  const open = { acceptsSubmissions: true, generatedForDocumentId: null };
  const reserved = { acceptsSubmissions: false, generatedForDocumentId: null };
  const automatic = { acceptsSubmissions: false, generatedForDocumentId: "d1" };
  // What insertAutoItem returns: bindAutoItem sets generatedForDocumentId
  // only after the checks, so the row alone reads as `reserved`.
  const inserted = { acceptsSubmissions: false, generatedForDocumentId: null };
  const candidacy = {
    kind: "candidacy" as const,
    dueAt: null,
    correctionRequestedAt: null,
  };
  const resolution = { ...candidacy, kind: "resolution" as const };
  const refused = {
    statusCode: 409,
    message: "El plazo de presentación de documentos ha terminado",
    data: { reason: "documents_deadline_passed" },
  };
  type Change = Parameters<typeof requirePresentationChangeOpen>[1];
  const check =
    (document: typeof candidacy | typeof resolution, change: Change) => () =>
      requirePresentationChangeOpen(document, change, calendar, between);

  it("refuses a kind whose deadline has passed, as creating it", () => {
    for (const item of [open, automatic]) {
      expect(
        check(candidacy, { kind: "resolution", before: item, after: item }),
      ).toThrow(expect.objectContaining(refused));
    }
  });

  it("refuses a kind change made with a move into a new automatic sub-item", () => {
    // The move binds the new sub-item to the document: never read as
    // reserved, so the deadline still applies.
    const after = presentationItemAfterMove("d1", open, inserted);
    expect(after).toEqual(automatic);
    expect(
      check(candidacy, { kind: "resolution", before: automatic, after }),
    ).toThrow(expect.objectContaining(refused));
  });

  it("refuses a move out of a reserved item past the kind's deadline", () => {
    // The Secretaría expected it there; a move to an item that takes
    // submissions would leave a draft the member cannot send.
    expect(
      check(resolution, {
        kind: "resolution",
        before: reserved,
        after: presentationItemAfterMove("d1", open, inserted),
      }),
    ).toThrow(expect.objectContaining(refused));
  });

  it("moves a draft already closed, or still open after the move", () => {
    const after = presentationItemAfterMove("d1", open, inserted);
    // A resolution past documents_close in an automatic sub-item: it could
    // not be sent before either.
    expect(
      check(resolution, { kind: "resolution", before: automatic, after }),
    ).not.toThrow();
    // A candidacy before candidacies_close, out of a reserved item too.
    for (const before of [automatic, reserved]) {
      expect(
        check(candidacy, { kind: "candidacy", before, after }),
      ).not.toThrow();
    }
    // Into an item reserved to the Secretaría (managers move it there).
    expect(
      check(resolution, {
        kind: "resolution",
        before: automatic,
        after: presentationItemAfterMove("d1", reserved, null),
      }),
    ).not.toThrow();
  });

  it("always takes a report, and never leaves one for a closed kind", () => {
    const report = { ...candidacy, kind: "report" as const };
    const late = {
      ...calendar,
      reports_close: new Date("2026-11-01T10:00:00Z"),
    };
    const afterAll = new Date("2026-11-06T10:00:00Z");
    expect(() =>
      requirePresentationChangeOpen(
        resolution,
        { kind: "report", before: open, after: open },
        late,
        afterAll,
      ),
    ).not.toThrow();
    expect(() =>
      requirePresentationChangeOpen(
        report,
        { kind: "resolution", before: open, after: open },
        late,
        afterAll,
      ),
    ).toThrow(expect.objectContaining(refused));
  });

  it("takes a kind still in its deadline, and always keeps the current one", () => {
    expect(
      check(resolution, { kind: "venue", before: open, after: open }),
    ).not.toThrow();
    // A resolution past documents_close stays a resolution (title, summary).
    expect(
      check(resolution, { kind: "resolution", before: open, after: open }),
    ).not.toThrow();
  });

  it("leaves expected documents and corrections free, as presentationClosed", () => {
    const moved = presentationItemAfterMove("d1", open, inserted);
    const exempt = [
      { document: { ...candidacy, dueAt: at }, before: open, after: moved },
      { document: candidacy, before: reserved, after: reserved },
      {
        document: { ...candidacy, correctionRequestedAt: at },
        before: open,
        after: moved,
      },
    ];
    for (const { document, before, after } of exempt) {
      expect(() =>
        requirePresentationChangeOpen(
          document,
          { kind: "resolution", before, after },
          calendar,
          between,
        ),
      ).not.toThrow();
    }
  });
});

describe("assemblySettings", () => {
  it("merges stored values over the defaults", () => {
    expect(
      assemblySettings({ settings: { tieRule: "repeat" } as never }),
    ).toMatchObject({ tieRule: "repeat", denominator: "present" });
    expect(assemblySettings({ settings: null as never }).tieRule).toBe(
      "rejected",
    );
  });

  it("drops keys of removed policies", () => {
    const settings = assemblySettings({
      settings: {
        amendmentVisibility: "after_close",
        positionVisibility: "public",
      } as never,
    });
    expect(settings).not.toHaveProperty("amendmentVisibility");
    // Who sees the answers is decided per document now.
    expect(settings).not.toHaveProperty("positionVisibility");
  });
});

describe("toDocumentSummaryDto", () => {
  const row = {
    id: "d1",
    slug: "informe",
    agendaItemId: "i1",
    kind: "executive_report",
    format: "structured",
    title: "Informe",
    reference: null,
    status: "draft",
    amendable: true,
    voted: true,
    majority: "two_thirds",
    publishedAt: null,
    submittedAt: null,
    dueAt: at,
    correctionNote: "Falta el resumen",
    correctionRequestedAt: at,
    consolidatedVersionId: null,
    finalVoteId: null,
    updatedAt: at,
  } as unknown as Parameters<typeof toDocumentSummaryDto>[0];
  const extra = {
    proponent: null,
    coProponents: [],
    amendmentCount: 0,
    hasAmendments: null,
    window: { opensAt: null, closesAt: null, open: false },
    hasContent: false,
    late: false,
  };

  it("shows the correction only to presenters and managers", () => {
    expect(
      toDocumentSummaryDto(row, { ...extra, showCorrection: true }),
    ).toMatchObject({
      dueAt: at.toISOString(),
      hasContent: false,
      correctionNote: "Falta el resumen",
      correctionRequestedAt: at.toISOString(),
    });
    expect(
      toDocumentSummaryDto(row, { ...extra, showCorrection: false }),
    ).toMatchObject({ correctionNote: null, correctionRequestedAt: null });
  });

  it("carries the co-presenters and the rule for accepted amendments", () => {
    const co = {
      id: "m2",
      acronym: "CEUM",
      name: "CEUM",
      kind: "asociado" as const,
    };
    expect(
      toDocumentSummaryDto(
        { ...row, acceptedAmendments: "incorporate" },
        { ...extra, coProponents: [co], showCorrection: false },
      ),
    ).toMatchObject({ coProponents: [co], acceptedAmendments: "incorporate" });
  });

  it("gives the final vote's result only with a final vote (DOC-4)", () => {
    expect(
      toDocumentSummaryDto(row, {
        ...extra,
        showCorrection: false,
        finalVoteResult: "approved",
      }).finalVoteResult,
    ).toBeNull();
    expect(
      toDocumentSummaryDto(
        { ...row, finalVoteId: "v1" },
        { ...extra, showCorrection: false, finalVoteResult: "rejected" },
      ).finalVoteResult,
    ).toBe("rejected");
  });
});

describe("toVersionDto", () => {
  const unapplied = [{ amendmentId: "X", conflictsWith: ["Y"] }];
  const version = (kind: "base" | "consolidated") =>
    ({
      id: "v1",
      documentId: "d1",
      number: 2,
      kind,
      blocks: [],
      contentHash: "h",
      note: null,
      replacesVersionId: null,
      pendingPassages: null,
      unappliedAmendments: unapplied,
      createdByUserId: null,
      createdAt: at,
      updatedAt: at,
    }) as unknown as Parameters<typeof toVersionDto>[0];

  it("carries the unapplied amendments of a consolidated version", () => {
    expect(toVersionDto(version("consolidated")).unappliedAmendments).toEqual(
      unapplied,
    );
  });

  it("gives none for any other version, whatever the column holds", () => {
    expect(toVersionDto(version("base")).unappliedAmendments).toEqual([]);
  });
});

describe("finalVoteConsolidation", () => {
  const p = (id: string, text: string) => ({
    id,
    type: "paragraph" as const,
    text,
    marks: [],
  });
  const base = [
    p("b1", "Las ratios se disparan en muchas asignaturas."),
    p("b2", "Hace falta un modelo centrado en el estudiantado."),
  ];
  const replace = (blockId: string, find: string, text: string) => {
    const block = base.find((item) => item.id === blockId)!;
    const from = block.text.indexOf(find);
    return {
      op: "replace" as const,
      blockId,
      from,
      to: from + find.length,
      text,
      baseText: find,
    };
  };
  // An approved amendment whose op no longer fits the base.
  const broken = {
    id: "X",
    ops: [{ ...replace("b1", "muchas", "bastantes"), baseText: "otras" }],
  };
  // Two approved amendments changing the same text: a passage to word.
  const a = { id: "A", ops: [replace("b1", "muchas", "bastantes")] };
  const b = {
    id: "B",
    ops: [replace("b1", "en muchas asignaturas", "en asignaturas troncales")],
  };

  it("stores an approval without the amendments it cannot apply", () => {
    const stored = finalVoteConsolidation(
      consolidateApproved(base, [broken]),
      "approved",
      false,
    );
    expect(stored.unapplied).toEqual([{ amendmentId: "X", conflictsWith: [] }]);
    expect(stored.blocks).toEqual(base);
    expect(stored.applied).not.toContain("X");
  });

  it("records a rejection with them too", () => {
    expect(() =>
      finalVoteConsolidation(
        consolidateApproved(base, [broken]),
        "rejected",
        false,
      ),
    ).not.toThrow();
  });

  it("refuses an approval with a passage still to word unless left pending", () => {
    const outcome = consolidateApproved(base, [a, b]);
    let refused: { statusCode?: number; data?: { pendingPassages?: unknown } } =
      {};
    try {
      finalVoteConsolidation(outcome, "approved", false);
    } catch (error) {
      refused = error as typeof refused;
    }
    expect(refused.statusCode).toBe(409);
    expect(refused.data?.pendingPassages).toBeDefined();
    expect(
      finalVoteConsolidation(outcome, "approved", true).pending.length,
    ).toBeGreaterThan(0);
  });
});

describe("finalVoteMajority", () => {
  it("counts under the document's majority, or a higher one", () => {
    const vote = { method: "show_of_hands" as const };
    expect(finalVoteMajority(vote, "two_thirds")).toBe("two_thirds");
    expect(finalVoteMajority({ ...vote, majority: "absolute" }, "simple")).toBe(
      "absolute",
    );
  });

  it("lowers it only with a note that says why", () => {
    const vote = {
      method: "show_of_hands" as const,
      majority: "simple" as const,
    };
    for (const note of [undefined, null, "  "]) {
      expect(() => finalVoteMajority({ ...vote, note }, "two_thirds")).toThrow(
        expect.objectContaining({
          statusCode: 422,
          data: expect.objectContaining({
            reason: "final_vote_majority_lowered",
          }),
        }),
      );
    }
    expect(
      finalVoteMajority({ ...vote, note: "Acuerdo de la Mesa" }, "two_thirds"),
    ).toBe("simple");
  });

  it("asks nothing of an assent, which is not counted", () => {
    expect(
      finalVoteMajority({ method: "assent", majority: "simple" }, "absolute"),
    ).toBe("simple");
  });
});

describe("the final vote counted under the assembly's lock (CON-3)", () => {
  /**
   * A stub db whose transaction answers each select in turn with the next of
   * `selects`, and the tables those selects read, in order.
   */
  function stubTransaction(selects: unknown[][]) {
    const tables: unknown[] = [];
    const select = () => {
      const rows = selects.shift() ?? [];
      const node: unknown = new Proxy(
        {},
        {
          get: (_target, key) => {
            if (key === "then") {
              return (resolve: (value: unknown) => void) => resolve(rows);
            }
            if (key === "from") {
              return (table: unknown) => {
                tables.push(table);
                return node;
              };
            }
            return () => node;
          },
        },
      );
      return node;
    };
    const transaction = vi.fn(
      async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({ select }),
    );
    Object.assign(stubDb, { transaction });
    return { tables, transaction };
  }

  /** A final vote on document "doc", read before the transaction with `settings`. */
  function voteWith(
    settings: typeof DEFAULT_ASSEMBLY_SETTINGS,
    counts: { inFavor: number; against: number; abstentions: number },
  ) {
    return recordFinalVote(
      {
        actor: {},
        assembly: { id: "asm", status: "in_session", settings },
        document: { id: "doc" },
      } as never,
      { vote: { method: "show_of_hands", ...counts } } as never,
    );
  }

  it("reads the latest headcount after locking the assembly, in its transaction", async () => {
    vi.mocked(actorHelpers.canRecordResults).mockReturnValue(true);
    // The assembly, the headcount, then no document, which ends the vote
    // with a 404 once both were read.
    const { tables, transaction } = stubTransaction([
      [{ status: "in_session", settings: DEFAULT_ASSEMBLY_SETTINGS }],
      [{ id: "hc2", present: 10 }],
      [],
    ]);
    await expect(
      voteWith(DEFAULT_ASSEMBLY_SETTINGS, {
        inFavor: 8,
        against: 1,
        abstentions: 1,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(tables.slice(0, 2)).toEqual([assemblies, headcounts]);
  });

  it("counts with the settings read under that lock, not those read before it", async () => {
    vi.mocked(actorHelpers.canRecordResults).mockReturnValue(true);
    // Read before the lock, the denominator was the valid votes, so the
    // present would stay empty; under the lock it is the members present,
    // so the headcount's 10 fill it and 20 votes are too many.
    stubTransaction([
      [{ status: "in_session", settings: DEFAULT_ASSEMBLY_SETTINGS }],
      [{ id: "hc2", present: 10 }],
      [
        {
          id: "doc",
          status: "published",
          voted: true,
          finalVoteId: null,
          majority: "simple",
        },
      ],
      [],
    ]);
    await expect(
      voteWith(
        { ...DEFAULT_ASSEMBLY_SETTINGS, denominator: "valid_votes" },
        { inFavor: 20, against: 0, abstentions: 0 },
      ),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it("answers 404 when the assembly is gone by the time it is locked", async () => {
    vi.mocked(actorHelpers.canRecordResults).mockReturnValue(true);
    const { tables } = stubTransaction([[]]);
    await expect(
      voteWith(DEFAULT_ASSEMBLY_SETTINGS, {
        inFavor: 8,
        against: 1,
        abstentions: 1,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(tables).toEqual([assemblies]);
  });

  it("refuses while amendments are unpublished or undecided, saying which and why", async () => {
    vi.mocked(actorHelpers.canRecordResults).mockReturnValue(true);
    // By assent (no headcount read): the assembly, the document, its
    // co-presenters, the milestones (it did not come in late), then its
    // amendments.
    stubTransaction([
      [{ status: "in_session", settings: DEFAULT_ASSEMBLY_SETTINGS }],
      [
        {
          id: "doc",
          status: "published",
          voted: true,
          finalVoteId: null,
          majority: "simple",
        },
      ],
      [],
      [],
      [
        // Published and undecided: the Mesa decides it first.
        { id: "pub", status: "submitted", validatedAt: at, publishedAt: at },
        // Accepted by an office of the CEA before its publication.
        { id: "acc", status: "approved", validatedAt: at, publishedAt: null },
        // Validated, not published, undecided.
        { id: "val", status: "submitted", validatedAt: at, publishedAt: null },
        // Never validated: it lapses, it does not block.
        {
          id: "new",
          status: "submitted",
          validatedAt: null,
          publishedAt: null,
        },
        { id: "ok", status: "approved", validatedAt: at, publishedAt: at },
        { id: "no", status: "rejected", validatedAt: at, publishedAt: null },
        { id: "dr", status: "draft", validatedAt: null, publishedAt: null },
      ],
    ]);
    await expect(
      recordFinalVote(
        {
          actor: {},
          assembly: {
            id: "asm",
            status: "in_session",
            settings: DEFAULT_ASSEMBLY_SETTINGS,
          },
          document: { id: "doc" },
        } as never,
        { vote: { method: "assent" } } as never,
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      data: {
        reason: "final_vote_amendments_open",
        blocking: [
          { id: "pub", cause: "undecided" },
          { id: "acc", cause: "unpublished" },
          { id: "val", cause: "unpublished" },
        ],
      },
    });
  });

  /** A document sent after `documents_close`, read under the lock. */
  const lateDocument = {
    id: "doc",
    assemblyId: "asm",
    kind: "positioning",
    status: "published",
    voted: true,
    finalVoteId: null,
    majority: "simple",
    agendaItemId: null,
    dueAt: null,
    submittedAt: new Date(at.getTime() + 60_000),
    publishedAt: new Date(at.getTime() + 120_000),
  };
  const closedAt = [{ key: "documents_close", at }];
  const voteByAssent = () =>
    recordFinalVote(
      {
        actor: {},
        assembly: {
          id: "asm",
          status: "in_session",
          settings: DEFAULT_ASSEMBLY_SETTINGS,
        },
        document: { id: "doc" },
      } as never,
      { vote: { method: "assent" } } as never,
    );

  it("refuses a late document the assembly has not decided to treat", async () => {
    vi.mocked(actorHelpers.canRecordResults).mockReturnValue(true);
    // The assembly, the document, its co-presenters, the milestones, its
    // first presentation, then no decision on it.
    const { tables } = stubTransaction([
      [{ status: "in_session", settings: DEFAULT_ASSEMBLY_SETTINGS }],
      [lateDocument],
      [],
      closedAt,
      // No earlier presentation (no correction since).
      [],
      [],
    ]);
    await expect(voteByAssent()).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: "document_late_undecided" },
    });
    expect(tables).toHaveLength(6);
  });

  it("refuses a late document the assembly decided not to treat", async () => {
    vi.mocked(actorHelpers.canRecordResults).mockReturnValue(true);
    // «No tratarlo» by assent, then «Tratarlo» voted down: still not treated.
    const { tables } = stubTransaction([
      [{ status: "in_session", settings: DEFAULT_ASSEMBLY_SETTINGS }],
      [lateDocument],
      [],
      closedAt,
      // No earlier presentation (no correction since).
      [],
      [
        {
          id: "d1",
          kind: "inadmission_document",
          documentId: "doc",
          decidedAt: at,
          voteResult: null,
        },
        {
          id: "d2",
          kind: "admit_late_document",
          documentId: "doc",
          decidedAt: new Date(at.getTime() + 1000),
          voteResult: "rejected",
        },
      ],
    ]);
    await expect(voteByAssent()).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: "document_not_treated" },
    });
    expect(tables).toHaveLength(6);
  });
});

describe("groupDocumentFiles", () => {
  const current = "0b6f3a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b.pdf";
  const replaced = "1c7a4b5f-2d3e-4f60-9b0c-1d2e3f4a5b6c.pdf";
  const prepared = "2d8b5c60-3e4f-4071-a1b2-2e3f4a5b6c7d.pdf";
  const signed = "3e9c6d71-4f50-4182-b2c3-3f4a5b6c7d8e.pdf";

  it("groups each document's PDFs, once each, its images and its signing's PDFs", () => {
    const [d1, d2] = groupDocumentFiles(
      [
        { id: "d1", fileUrl: `${PDF_URL_PREFIX}${current}` },
        { id: "d2", fileUrl: null },
      ],
      [
        // The current PDF has its row too: counted once.
        { documentId: "d1", storedName: current },
        { documentId: "d1", storedName: replaced },
      ],
      [{ documentId: "d1", id: "i1", mimeType: "image/png" }],
      [
        {
          documentId: "d1",
          prepared,
          signed: `/api/uploads/agreements/${signed}`,
        },
      ],
    );
    expect(d1).toEqual({
      fileUrls: [`${PDF_URL_PREFIX}${current}`, `${PDF_URL_PREFIX}${replaced}`],
      images: [{ id: "i1", mimeType: "image/png" }],
      signing: { prepared, signed },
    });
    expect(d2).toEqual({
      fileUrls: [],
      images: [],
      signing: { prepared: null, signed: null },
    });
  });

  it("leaves out a signed PDF outside the agreements' uploads", () => {
    const [d1] = groupDocumentFiles(
      [{ id: "d1", fileUrl: null }],
      [],
      [],
      [{ documentId: "d1", prepared: null, signed: `/elsewhere/${signed}` }],
    );
    expect(d1?.signing).toEqual({ prepared: null, signed: null });
  });
});

describe("documentCapabilities in a closed assembly (owner's decision of 2026-12-16)", () => {
  const submitted = {
    ...doc({ status: "submitted", submittedAt: at }),
    format: "structured",
    amendable: true,
    proponentMemberId: null,
    coProponentMemberIds: [],
    submittedByUserId: null,
    consolidatedVersionId: null,
  } as unknown as PresentedRow;
  const window = { opensAt: null, closesAt: null };
  const actor = (isAdmin: boolean) =>
    ({
      isAdmin,
      memberId: null,
      user: { id: "u1" },
      can: () => true,
    }) as unknown as CapabilityActor;
  const capabilities = (isAdmin: boolean, status: "in_session" | "closed") =>
    documentCapabilities(actor(isAdmin), { status }, submitted, window, false);

  it("turns the Secretaría's writes off, keeping what it reads", () => {
    vi.mocked(actorHelpers.canManageDocuments).mockReturnValue(true);
    vi.mocked(actorHelpers.canModerate).mockReturnValue(true);
    expect(capabilities(false, "in_session")).toMatchObject({
      edit: true,
      publish: true,
      delete: true,
      withdraw: true,
    });
    expect(capabilities(false, "closed")).toMatchObject({
      edit: false,
      publish: false,
      delete: false,
      position: false,
      withdraw: false,
      postpone: false,
      restore: false,
      manage: true,
      moderate: true,
    });
  });

  it("leaves an Admin every write", () => {
    vi.mocked(actorHelpers.canManageDocuments).mockReturnValue(true);
    vi.mocked(actorHelpers.canModerate).mockReturnValue(true);
    expect(capabilities(true, "closed")).toEqual(
      capabilities(true, "in_session"),
    );
  });
});
