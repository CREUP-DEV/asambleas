import { describe, expect, it } from "vitest";
import type { VoteInput } from "~~/shared/types/api";
import {
  sessionCleanVote,
  sessionVoteExpectedHeadcount,
  sessionWithExpectedHeadcount,
} from "./sessionModel";

describe("sessionVoteExpectedHeadcount (CON-3)", () => {
  const shown = { id: "count-2" };

  it("sends the count the form shows, or null when none was taken", () => {
    expect(
      sessionVoteExpectedHeadcount({ method: "show_of_hands" }, shown),
    ).toBe("count-2");
    expect(sessionVoteExpectedHeadcount({ method: "secret" }, null)).toBe(null);
  });

  it("sends nothing before the counts are read, for assent or with ballots", () => {
    expect(
      sessionVoteExpectedHeadcount({ method: "show_of_hands" }, undefined),
    ).toBeUndefined();
    expect(
      sessionVoteExpectedHeadcount({ method: "assent" }, shown),
    ).toBeUndefined();
    expect(
      sessionVoteExpectedHeadcount(
        {
          method: "roll_call",
          ballots: [{ memberId: "m1", choice: "in_favor" }],
        },
        shown,
      ),
    ).toBeUndefined();
    // A roll call typed as counts is a counted vote like any other.
    expect(sessionVoteExpectedHeadcount({ method: "roll_call" }, shown)).toBe(
      "count-2",
    );
  });

  it("adds the token after the vote is cleaned, which would drop it", () => {
    const vote: VoteInput = {
      method: "show_of_hands",
      inFavor: 10,
      against: 2,
    };
    expect(sessionWithExpectedHeadcount(sessionCleanVote(vote), shown)).toEqual(
      { ...vote, expectedHeadcountId: "count-2" },
    );
    expect(sessionWithExpectedHeadcount(vote, undefined)).toBe(vote);
  });
});
