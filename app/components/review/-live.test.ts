import { describe, expect, it } from "vitest";
import {
  affectsReviewQueue,
  refetchesAfterWrite,
  REVIEW_OUTCOME_TYPES,
  reviewWatchedIds,
  reviewWatchedIdsWhile,
  validatedListLivePlan,
} from "./-live";

describe("refetchesAfterWrite", () => {
  it("replaces a read on its way, which may have left before the write", () => {
    expect(refetchesAfterWrite({ status: "pending", connected: true })).toBe(
      true,
    );
    expect(refetchesAfterWrite({ status: "pending", connected: false })).toBe(
      true,
    );
  });

  it("leaves the refetch to the write's live event otherwise", () => {
    expect(refetchesAfterWrite({ status: "success", connected: true })).toBe(
      false,
    );
    expect(refetchesAfterWrite({ status: "error", connected: true })).toBe(
      false,
    );
    expect(refetchesAfterWrite({ status: "idle", connected: true })).toBe(
      false,
    );
  });

  it("refetches at once without the live stream, which may bring no event", () => {
    expect(refetchesAfterWrite({ status: "success", connected: false })).toBe(
      true,
    );
    expect(refetchesAfterWrite({ status: "error", connected: false })).toBe(
      true,
    );
  });
});

describe("affectsReviewQueue", () => {
  it("reacts to documents and amendments entering or leaving the inbox", () => {
    expect(affectsReviewQueue([{ type: "document_submitted" }])).toBe(true);
    expect(affectsReviewQueue([{ type: "amendment_validated" }])).toBe(true);
    expect(affectsReviewQueue([{ type: "amendment_admitted" }])).toBe(true);
  });

  it("reacts to the Mesa settling a late one waiting for the assembly", () => {
    expect(affectsReviewQueue([{ type: "amendment_inadmissible" }])).toBe(true);
    expect(affectsReviewQueue([{ type: "amendment_lapsed" }])).toBe(true);
    expect(affectsReviewQueue([{ type: "amendment_withdrawn" }])).toBe(true);
  });

  it("reacts to the main authors answering a transactional", () => {
    expect(affectsReviewQueue([{ type: "acceptance_recorded" }])).toBe(true);
  });

  it("reacts to an amendment replaced by a transactional", () => {
    expect(affectsReviewQueue([{ type: "amendment_transacted" }])).toBe(true);
  });

  it("reacts to outcomes, which close transactionals still waiting", () => {
    expect(affectsReviewQueue([{ type: "amendment_approved" }])).toBe(true);
    expect(affectsReviewQueue([{ type: "amendment_rejected" }])).toBe(true);
    expect(affectsReviewQueue([{ type: "document_voted" }])).toBe(true);
    expect(affectsReviewQueue([{ type: "final_vote_annulled" }])).toBe(true);
  });

  it("reacts to the polling fallback, when anything may have changed", () => {
    expect(affectsReviewQueue([{ type: "poll" }])).toBe(true);
  });

  it("ignores vote tallies, positions and draft edits", () => {
    expect(
      affectsReviewQueue([
        { type: "live_changed" },
        { type: "vote_recorded" },
        { type: "position_changed" },
        { type: "amendment_updated" },
        { type: "document_content_updated" },
      ]),
    ).toBe(false);
  });

  it("reacts when any event of the batch matters", () => {
    expect(
      affectsReviewQueue([
        { type: "vote_recorded" },
        { type: "document_published" },
      ]),
    ).toBe(true);
    expect(affectsReviewQueue([])).toBe(false);
  });

  it("ignores a draft being created: drafts never wait for validation", () => {
    expect(affectsReviewQueue([{ type: "amendment_created" }])).toBe(false);
  });
});

/** A queue row with just what reviewWatchedIds reads. */
function row(
  id: string,
  extra: { sourceIds?: string[]; transactionalIds?: string[] } = {},
) {
  return {
    amendment: {
      id,
      sourceIds: extra.sourceIds ?? [],
      transactionalIds: extra.transactionalIds ?? [],
    },
  };
}

describe("reviewWatchedIds", () => {
  it("holds the listed amendments, what they group and what groups them", () => {
    const ids = reviewWatchedIds([
      row("a1", { transactionalIds: ["t9"] }),
      row("t1", { sourceIds: ["s1", "s2"] }),
    ]);
    expect([...(ids ?? [])].sort()).toEqual(["a1", "s1", "s2", "t1", "t9"]);
  });

  it("is null while the list is not loaded, and empty for an empty one", () => {
    expect(reviewWatchedIds(null)).toBeNull();
    expect(reviewWatchedIds(undefined)).toBeNull();
    expect(reviewWatchedIds([])?.size).toBe(0);
  });
});

describe("reviewWatchedIdsWhile", () => {
  const rows = [row("a1")];
  const outcome = [{ type: "amendment_rejected", entityId: "x9" }] as const;

  it("watches the ids held once the read has landed", () => {
    expect([...(reviewWatchedIdsWhile("success", rows) ?? [])]).toEqual(["a1"]);
    expect(
      affectsReviewQueue(outcome, reviewWatchedIdsWhile("success", rows)),
    ).toBe(false);
  });

  it("counts every outcome while a read is on its way", () => {
    expect(reviewWatchedIdsWhile("pending", rows)).toBeNull();
    expect(
      affectsReviewQueue(outcome, reviewWatchedIdsWhile("pending", rows)),
    ).toBe(true);
  });
});

describe("affectsReviewQueue with the ids the queue holds", () => {
  const watched = reviewWatchedIds([
    row("a1"),
    row("t1", { sourceIds: ["s1"] }),
  ]);

  it("ignores a vote on an amendment the queue does not hold", () => {
    for (const type of REVIEW_OUTCOME_TYPES) {
      expect(affectsReviewQueue([{ type, entityId: "other" }], watched)).toBe(
        false,
      );
    }
  });

  it("ignores every vote with an empty queue", () => {
    expect(
      affectsReviewQueue(
        [{ type: "amendment_approved", entityId: "a1" }],
        reviewWatchedIds([]),
      ),
    ).toBe(false);
  });

  it("reacts to an outcome of a listed amendment or of what one groups", () => {
    expect(
      affectsReviewQueue(
        [{ type: "amendment_withdrawn", entityId: "a1" }],
        watched,
      ),
    ).toBe(true);
    expect(
      affectsReviewQueue(
        [{ type: "amendment_approved", entityId: "s1" }],
        watched,
      ),
    ).toBe(true);
    expect(
      affectsReviewQueue(
        [{ type: "amendment_lapsed", entityId: "t1" }],
        watched,
      ),
    ).toBe(true);
  });

  it("keeps reacting to submissions, admissions, validations and publications", () => {
    for (const type of [
      "amendment_submitted",
      "amendment_admitted",
      "amendment_inadmissible",
      "amendment_validated",
      "amendment_published",
      "amendment_reopened",
      "acceptance_recorded",
      "document_submitted",
      "document_published",
      "document_voted",
      "poll",
    ] as const) {
      expect(affectsReviewQueue([{ type, entityId: "other" }], watched)).toBe(
        true,
      );
      expect(
        affectsReviewQueue([{ type, entityId: "other" }], new Set<string>()),
      ).toBe(true);
    }
  });
});

describe("validatedListLivePlan", () => {
  const rows = [row("a1"), row("a2")];

  it("does nothing on a batch with nothing of the inbox", () => {
    expect(validatedListLivePlan([{ type: "vote_recorded" }], rows)).toBe(
      "none",
    );
  });

  it("drops listed amendments decided, with no read", () => {
    expect(
      validatedListLivePlan(
        [
          { type: "vote_recorded", entityId: "v1" },
          { type: "amendment_approved", entityId: "a1" },
          { type: "amendment_rejected", entityId: "x9" },
        ],
        rows,
      ),
    ).toEqual({ drop: ["a1"] });
  });

  it("does nothing when only amendments it does not list were decided", () => {
    expect(
      validatedListLivePlan(
        [{ type: "amendment_rejected", entityId: "x9" }],
        rows,
      ),
    ).toBe("none");
  });

  it("reads again on a withdrawal, which may set grouped ones free", () => {
    expect(
      validatedListLivePlan(
        [
          { type: "amendment_approved", entityId: "a1" },
          { type: "amendment_withdrawn", entityId: "t1" },
        ],
        rows,
      ),
    ).toBe("reload");
  });

  it("reads again on anything else of the inbox, or with no list yet", () => {
    expect(validatedListLivePlan([{ type: "amendment_published" }], rows)).toBe(
      "reload",
    );
    expect(
      validatedListLivePlan(
        [{ type: "amendment_approved", entityId: "a1" }],
        null,
      ),
    ).toBe("reload");
  });

  it("decision of an unlisted id while reading → reload", () => {
    const batch = [{ type: "amendment_rejected", entityId: "x9" }] as const;
    expect(validatedListLivePlan(batch, rows)).toBe("none");
    expect(validatedListLivePlan(batch, rows, true)).toBe("reload");
    expect(
      validatedListLivePlan(
        [{ type: "amendment_approved", entityId: "a1" }],
        rows,
        true,
      ),
    ).toBe("reload");
  });

  it("does nothing while reading on a batch with nothing of the inbox", () => {
    expect(validatedListLivePlan([{ type: "vote_recorded" }], rows, true)).toBe(
      "none",
    );
  });
});
