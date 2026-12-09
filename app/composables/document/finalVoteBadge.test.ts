import { describe, expect, it } from "vitest";
import { finalVoteBadge } from "./finalVoteBadge";

describe("finalVoteBadge", () => {
  it("shows nothing without a final vote", () => {
    expect(
      finalVoteBadge({ finalVoteResult: null, pendingConciliation: 0 }),
    ).toBeNull();
  });

  it("reads a rejection as rejected", () => {
    expect(
      finalVoteBadge({ finalVoteResult: "rejected", pendingConciliation: 0 }),
    ).toBe("rejected");
  });

  it("reads an approval with its final text as approved", () => {
    expect(
      finalVoteBadge({ finalVoteResult: "approved", pendingConciliation: 0 }),
    ).toBe("approved");
  });

  it("reads an approval whose text is not final yet as pending", () => {
    expect(
      finalVoteBadge({ finalVoteResult: "approved", pendingConciliation: 2 }),
    ).toBe("approvedPending");
  });

  it("never reads a rejection as pending: it stores no text", () => {
    expect(
      finalVoteBadge({ finalVoteResult: "rejected", pendingConciliation: 1 }),
    ).toBe("rejected");
  });
});
