import { describe, expect, it } from "vitest";
import { amendmentDto } from "~~/shared/testing/dtos";
import type { AmendmentDto } from "~~/shared/types/api";
import {
  liveBlocAssent,
  liveBlocEntries,
  liveBlocSnapshot,
  liveDebatedOutcome,
  livePendingAnswers,
  type LiveBlocSnapshot,
} from "./-model";

const noVote = null;

describe("liveDebatedOutcome (ACC-ENM-10)", () => {
  it("says the outcome the amendment in debate reached without a vote", () => {
    expect(
      liveDebatedOutcome(
        { id: "a", state: "debating" },
        { id: "a", state: "approved" },
        noVote,
      ),
    ).toBe("approved");
    expect(
      liveDebatedOutcome(
        { id: "a", state: "late" },
        { id: "a", state: "inadmissible" },
        noVote,
      ),
    ).toBe("inadmissible");
    expect(
      liveDebatedOutcome(
        { id: "a", state: "debating" },
        { id: "a", state: "withdrawn" },
        noVote,
      ),
    ).toBe("withdrawn");
  });

  it("stays quiet on another amendment or a move between open states", () => {
    expect(
      liveDebatedOutcome(
        { id: "a", state: "debating" },
        { id: "b", state: "approved" },
        noVote,
      ),
    ).toBeNull();
    expect(
      liveDebatedOutcome(
        { id: "a", state: "late" },
        { id: "a", state: "debating" },
        noVote,
      ),
    ).toBeNull();
    expect(
      liveDebatedOutcome(null, { id: "a", state: "approved" }, noVote),
    ).toBeNull();
    // Already decided: a later change is not a new outcome.
    expect(
      liveDebatedOutcome(
        { id: "a", state: "approved" },
        { id: "a", state: "incorporated" },
        noVote,
      ),
    ).toBeNull();
  });

  it("leaves the result to the vote that decided it", () => {
    const base = { blocAmendmentIds: null, options: null };
    expect(
      liveDebatedOutcome(
        { id: "a", state: "debating" },
        { id: "a", state: "rejected" },
        { ...base, subjectType: "amendment", subjectId: "a" },
      ),
    ).toBeNull();
    expect(
      liveDebatedOutcome(
        { id: "a", state: "debating" },
        { id: "a", state: "approved" },
        {
          subjectType: "document",
          subjectId: "d",
          blocAmendmentIds: ["a", "b"],
          options: null,
        },
      ),
    ).toBeNull();
    expect(
      liveDebatedOutcome(
        { id: "a", state: "debating" },
        { id: "a", state: "approved" },
        {
          subjectType: "document",
          subjectId: "d",
          blocAmendmentIds: null,
          options: [{ amendmentIds: ["a"], count: 3 }],
        },
      ),
    ).toBeNull();
    // A vote on something else does not say it.
    expect(
      liveDebatedOutcome(
        { id: "a", state: "debating" },
        { id: "a", state: "approved" },
        { ...base, subjectType: "amendment", subjectId: "b" },
      ),
    ).toBe("approved");
  });
});

describe("liveBlocAssent (ACC-ENM-10, the bloc)", () => {
  const published = (id: string, over: Partial<AmendmentDto> = {}) =>
    amendmentDto(id, [], {
      code: id.toUpperCase(),
      publishedAt: "2026-11-02T00:00:00Z",
      ...over,
    });
  const assented = (id: string) =>
    published(id, { status: "approved", approvalMethod: "assent" });
  const ids = ["a", "b", "c"];
  const snapshot = (list: AmendmentDto[]): LiveBlocSnapshot | null =>
    liveBlocSnapshot(ids, null, liveBlocEntries(ids, list), list);
  const open = snapshot([published("a"), published("b"), published("c")]);

  it("says once that the bloc on screen was approved by assent", () => {
    const all = snapshot([assented("a"), assented("b"), assented("c")]);
    expect(liveBlocAssent(open, all)).toEqual({ approved: 3, total: 3 });
    // The next refresh of the same bloc says nothing new.
    expect(liveBlocAssent(all, all)).toBeNull();
  });

  it("says how many when some could not be approved", () => {
    const some = snapshot([assented("a"), published("b"), assented("c")]);
    expect(liveBlocAssent(open, some)).toEqual({ approved: 2, total: 3 });
  });

  it("stays quiet on a bloc first read, another bloc or no assent", () => {
    // The amendments arriving after the page opened are not news.
    const empty = snapshot([]);
    const all = snapshot([assented("a"), assented("b"), assented("c")]);
    expect(empty?.total).toBe(0);
    expect(liveBlocAssent(empty, all)).toBeNull();
    expect(liveBlocAssent(null, all)).toBeNull();
    const other = liveBlocSnapshot(
      ["a", "b"],
      null,
      liveBlocEntries(["a", "b"], [assented("a"), assented("b")]),
      [assented("a"), assented("b")],
    );
    expect(liveBlocAssent(open, other)).toBeNull();
    // Approved some other way (by vote): not an assent.
    const voted = snapshot([
      published("a", { status: "approved", approvalMethod: "vote" }),
      published("b"),
      published("c"),
    ]);
    expect(liveBlocAssent(open, voted)).toBeNull();
  });

  it("has no snapshot without a bloc or for a proposal on admission", () => {
    expect(liveBlocSnapshot([], null, [], [])).toBeNull();
    expect(liveBlocSnapshot(null, null, [], [])).toBeNull();
    expect(liveBlocSnapshot(ids, "admit", [], [])).toBeNull();
  });
});

describe("livePendingAnswers (UXM-8)", () => {
  const can = (accept: boolean) => ({
    ...amendmentDto("x", []).can,
    accept,
  });

  it("lists the transactionals waiting for the reader's answer", () => {
    const waiting = amendmentDto("t1", [], {
      kind: "transactional",
      publishedAt: null,
      can: can(true),
    });
    const answered = amendmentDto("t2", [], {
      kind: "transactional",
      can: can(false),
    });
    const partial = amendmentDto("p1", [], { can: can(true) });
    expect(
      livePendingAnswers([partial, waiting, answered]).map((item) => item.id),
    ).toEqual(["t1"]);
    expect(livePendingAnswers([])).toEqual([]);
  });
});
