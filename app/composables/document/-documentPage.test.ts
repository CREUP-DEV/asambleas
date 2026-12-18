import { describe, expect, it } from "vitest";
import type { AmendmentDto, DocumentDto } from "~~/shared/types/api";
import {
  documentCanAmend,
  documentCanEditDraft,
  documentCanEditRecord,
  documentCanExportClean,
  documentCanTransact,
  documentDownloadsWithAmendments,
  documentInReview,
  documentIsPublished,
  documentOwnsASource,
  documentPositionsAction,
  documentPresentedBy,
  documentReviewLeads,
  documentShowsAcceptedToggle,
  documentShowsReviewEntry,
  documentShowsTransactEntry,
  documentTransactsAmendment,
  documentTransactsAny,
} from "./-documentPage";

const can = {
  edit: false,
  manage: false,
  publish: false,
  delete: false,
  amend: false,
  position: false,
  moderate: false,
  correctForm: null,
  conciliate: null,
};

/** A published document nobody can act on, with the given changes. */
function doc(
  overrides: Record<string, unknown> = {},
  capabilities: Partial<typeof can> = {},
): DocumentDto {
  return {
    status: "published",
    baseVersion: { id: "v1", blocks: [] },
    finalVote: null,
    proponent: { id: "m1" },
    coProponents: [{ id: "m2" }],
    amendable: true,
    positionsVisible: true,
    acceptedAmendments: "vote",
    positionsPublishedAt: null,
    positionsDebateStartedAt: null,
    ...overrides,
    can: { ...can, ...capabilities },
  } as unknown as DocumentDto;
}

describe("documentIsPublished and documentCanAmend", () => {
  it("needs a base version with blocks", () => {
    expect(documentIsPublished(doc(), 3)).toBe(true);
    expect(documentIsPublished(doc(), 0)).toBe(false);
    expect(documentIsPublished(doc({ baseVersion: null }), 3)).toBe(false);
    expect(documentIsPublished(null, 3)).toBe(false);
  });

  it("amends a published text without a final vote, with the right", () => {
    expect(documentCanAmend(doc({}, { amend: true }), true)).toBe(true);
    expect(documentCanAmend(doc({}, { amend: true }), false)).toBe(false);
    expect(documentCanAmend(doc(), true)).toBe(false);
    expect(
      documentCanAmend(doc({ finalVote: { id: "f" } }, { amend: true }), true),
    ).toBe(false);
  });
});

describe("the draft and the record", () => {
  it("edits the draft until it is published", () => {
    expect(documentCanEditDraft(doc({ status: "draft" }, { edit: true }))).toBe(
      true,
    );
    expect(documentCanEditDraft(doc({}, { edit: true }))).toBe(false);
    expect(documentCanEditDraft(doc({ status: "draft" }))).toBe(false);
  });

  it("reviews a submitted document as the Secretaría", () => {
    expect(
      documentInReview(doc({ status: "submitted" }, { manage: true })),
    ).toBe(true);
    expect(documentInReview(doc({}, { manage: true }))).toBe(false);
    expect(documentInReview(doc({ status: "submitted" }))).toBe(false);
  });

  it("manages the record where the draft is no longer edited", () => {
    expect(documentCanEditRecord(doc({}, { manage: true }), false, true)).toBe(
      true,
    );
    expect(documentCanEditRecord(doc({}, { manage: true }), true, true)).toBe(
      false,
    );
    expect(documentCanEditRecord(doc(), false, true)).toBe(false);
  });

  it("leaves the record of a closed assembly alone but for an Admin", () => {
    expect(documentCanEditRecord(doc({}, { manage: true }), false, false)).toBe(
      false,
    );
  });
});

describe("presenters and transactionals", () => {
  it("names the main presenter and the co-presenters", () => {
    expect(documentPresentedBy(doc(), "m1")).toBe(true);
    expect(documentPresentedBy(doc(), "m2")).toBe(true);
    expect(documentPresentedBy(doc(), "m3")).toBe(false);
    expect(documentPresentedBy(doc(), null)).toBe(false);
  });

  it("combines anyone's amendments as the Mesa, a presenter or by setting", () => {
    expect(
      documentTransactsAny(doc({}, { moderate: true }), false, "involved"),
    ).toBe(true);
    expect(documentTransactsAny(doc(), true, "involved")).toBe(true);
    expect(documentTransactsAny(doc(), false, "anyone")).toBe(true);
    expect(documentTransactsAny(doc(), false, undefined)).toBe(false);
  });

  const open = {
    structured: true,
    published: true,
    assemblyClosed: false,
    hasMember: true,
    presenter: false,
  };

  it("never transacts on a closed text", () => {
    const never = () => {
      throw new Error("not read");
    };
    for (const closed of [
      { ...open, structured: false },
      { ...open, published: false },
      { ...open, assemblyClosed: true },
    ]) {
      expect(
        documentCanTransact({
          ...closed,
          document: doc({}, { moderate: true }),
          transactsAny: never,
          ownsASource: never,
        }),
      ).toBe(false);
    }
    expect(
      documentCanTransact({
        ...open,
        document: doc({ finalVote: { id: "f" } }, { moderate: true }),
        transactsAny: never,
        ownsASource: never,
      }),
    ).toBe(false);
  });

  it("lets the Mesa transact without reading the rest", () => {
    const never = () => {
      throw new Error("not read");
    };
    expect(
      documentCanTransact({
        ...open,
        hasMember: false,
        document: doc({}, { moderate: true }),
        transactsAny: never,
        ownsASource: never,
      }),
    ).toBe(true);
  });

  it("asks a member who may combine anything to amend, present or be a party", () => {
    expect(
      documentCanTransact({
        ...open,
        document: doc({}, { amend: true }),
        transactsAny: () => true,
        ownsASource: () => false,
      }),
    ).toBe(true);
    // A party may propose without amendment:create, as the server's
    // canProposeTransactional lets isParty through before `anyone`.
    expect(
      documentCanTransact({
        ...open,
        document: doc(),
        transactsAny: () => true,
        ownsASource: () => true,
      }),
    ).toBe(true);
    expect(
      documentCanTransact({
        ...open,
        document: doc(),
        transactsAny: () => true,
        ownsASource: () => false,
      }),
    ).toBe(false);
  });

  it("otherwise needs one of the member's own amendments", () => {
    const input = {
      ...open,
      document: doc(),
      transactsAny: () => false,
    };
    expect(documentCanTransact({ ...input, ownsASource: () => true })).toBe(
      true,
    );
    expect(documentCanTransact({ ...input, ownsASource: () => false })).toBe(
      false,
    );
    expect(
      documentCanTransact({
        ...input,
        hasMember: false,
        ownsASource: () => true,
      }),
    ).toBe(false);
  });

  it("offers the transactional entry with something to combine", () => {
    expect(documentShowsTransactEntry(true, false, 2)).toBe(true);
    expect(documentShowsTransactEntry(true, true, 2)).toBe(false);
    expect(documentShowsTransactEntry(true, false, 0)).toBe(false);
    expect(documentShowsTransactEntry(false, false, 2)).toBe(false);
  });
});

describe("the parties to a transactional (MAN-4)", () => {
  /** A published, undecided amendment presented by `authorId`. */
  function amendment(
    id: string,
    authorId: string,
    overrides: Partial<AmendmentDto> = {},
  ): AmendmentDto {
    return {
      id,
      kind: "partial",
      status: "submitted",
      admission: null,
      decidedAt: null,
      reviewState: "published",
      ops: [{ op: "replace" }],
      acceptances: [],
      sourceIds: [],
      authors: [{ id: authorId }],
      ...overrides,
    } as unknown as AmendmentDto;
  }
  const own = amendment("a1", "m9");
  const other = amendment("a2", "m8");
  // An accepted transactional over the member's own amendment.
  const combined = amendment("t1", "m7", {
    kind: "transactional",
    sourceIds: ["a3"],
  });
  const ownTransacted = amendment("a3", "m9", { status: "transacted" });
  const byId = new Map(
    [own, other, combined, ownTransacted].map((entry) => [entry.id, entry]),
  );

  it("owns a source only when an eligible one has the member's original", () => {
    expect(documentOwnsASource([own, other], "m9", byId)).toBe(true);
    expect(documentOwnsASource([other], "m9", byId)).toBe(false);
    expect(documentOwnsASource([combined], "m9", byId)).toBe(true);
    // Its own, but no longer combinable: not a party to anything open.
    expect(documentOwnsASource([ownTransacted], "m9", byId)).toBe(false);
    expect(
      documentOwnsASource(
        [amendment("a4", "m9", { decidedAt: "2026-12-01" })],
        "m9",
        byId,
      ),
    ).toBe(false);
    expect(documentOwnsASource([own], null, byId)).toBe(false);
  });

  it("transacts a non-party's amendment only for whoever combines anyone's", () => {
    expect(documentTransactsAmendment(own, false, "m9", byId)).toBe(true);
    expect(documentTransactsAmendment(combined, false, "m9", byId)).toBe(true);
    expect(documentTransactsAmendment(other, false, "m9", byId)).toBe(false);
    expect(documentTransactsAmendment(other, true, "m9", byId)).toBe(true);
    // Never one that cannot be combined, whoever asks.
    expect(documentTransactsAmendment(ownTransacted, true, "m9", byId)).toBe(
      false,
    );
  });

  it("refuses a member who is not a party unless the assembly opens it", () => {
    const open = {
      document: doc({}, { amend: true }),
      structured: true,
      published: true,
      assemblyClosed: false,
      hasMember: true,
      presenter: false,
      ownsASource: () => documentOwnsASource([other], "m9", byId),
    };
    expect(
      documentCanTransact({
        ...open,
        transactsAny: () =>
          documentTransactsAny(open.document, false, "involved"),
      }),
    ).toBe(false);
    expect(
      documentCanTransact({
        ...open,
        transactsAny: () =>
          documentTransactsAny(open.document, false, "anyone"),
      }),
    ).toBe(true);
    // A presenter is a party whatever the setting.
    expect(
      documentCanTransact({
        ...open,
        document: doc(),
        presenter: true,
        transactsAny: () => documentTransactsAny(doc(), true, "involved"),
      }),
    ).toBe(true);
  });
});

describe("the review entry", () => {
  it("shows it to who answers, on a published text with amendments", () => {
    const positions = doc({}, { position: true });
    expect(documentShowsReviewEntry(positions, true, true, 1)).toBe(true);
    expect(documentShowsReviewEntry(positions, true, true, 0)).toBe(false);
    expect(documentShowsReviewEntry(positions, false, true, 1)).toBe(false);
    expect(documentShowsReviewEntry(doc(), true, true, 1)).toBe(false);
  });

  it("leads for the presenter with a backlog, unless composing", () => {
    const lead = {
      reviewEntry: true,
      presenter: true,
      backlog: 2,
      composing: false,
    };
    expect(documentReviewLeads(lead)).toBe(true);
    expect(documentReviewLeads({ ...lead, backlog: 0 })).toBe(false);
    expect(documentReviewLeads({ ...lead, presenter: false })).toBe(false);
    expect(documentReviewLeads({ ...lead, composing: true })).toBe(false);
  });
});

describe("downloads", () => {
  it("exports the clean text when published, or the draft to managers", () => {
    expect(documentCanExportClean(doc(), true)).toBe(true);
    expect(documentCanExportClean(doc(), false)).toBe(false);
    expect(
      documentCanExportClean(
        doc({ baseVersion: null, status: "draft" }, { manage: true }),
        true,
      ),
    ).toBe(true);
    expect(documentCanExportClean(doc({ baseVersion: null }), true)).toBe(
      false,
    );
  });

  it("goes out with its amendments once published", () => {
    expect(documentDownloadsWithAmendments(doc(), true)).toBe(true);
    expect(
      documentDownloadsWithAmendments(doc({ status: "draft" }), true),
    ).toBe(false);
    expect(documentDownloadsWithAmendments(doc(), false)).toBe(false);
  });
});

describe("documentPositionsAction", () => {
  it("offers nothing in a closed assembly but to an Admin", () => {
    expect(
      documentPositionsAction(doc({}, { manage: true }), false),
    ).toBeNull();
  });

  it("publishes the answers before the debate, as the Secretaría", () => {
    expect(documentPositionsAction(doc({}, { manage: true }), true)).toBe(
      "publish",
    );
    expect(documentPositionsAction(doc(), true)).toBeNull();
    expect(
      documentPositionsAction(
        doc({ amendable: false }, { manage: true }),
        true,
      ),
    ).toBeNull();
    expect(
      documentPositionsAction(doc({ status: "draft" }, { manage: true }), true),
    ).toBeNull();
  });

  it("takes them back until the debate starts, then never", () => {
    expect(
      documentPositionsAction(
        doc({ positionsPublishedAt: "2026-12-01T10:00:00Z" }, { manage: true }),
        true,
      ),
    ).toBe("unpublish");
    expect(
      documentPositionsAction(
        doc(
          {
            positionsPublishedAt: "2026-12-01T10:00:00Z",
            positionsDebateStartedAt: "2026-12-02T10:00:00Z",
          },
          { manage: true },
        ),
        true,
      ),
    ).toBeNull();
  });
});

describe("documentShowsAcceptedToggle", () => {
  it("adds the accepted ones while there is no final text", () => {
    expect(documentShowsAcceptedToggle(doc(), false)).toBe(true);
    expect(documentShowsAcceptedToggle(doc(), true)).toBe(false);
    expect(
      documentShowsAcceptedToggle(doc({ positionsVisible: false }), false),
    ).toBe(false);
    expect(
      documentShowsAcceptedToggle(
        doc({ acceptedAmendments: "incorporate" }),
        false,
      ),
    ).toBe(false);
  });
});
