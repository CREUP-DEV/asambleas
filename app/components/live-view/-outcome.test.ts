import { describe, expect, it } from "vitest";
import { liveDebatedOutcome } from "./-model";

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
