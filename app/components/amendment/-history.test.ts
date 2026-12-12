import { describe, expect, it } from "vitest";
import { annulledVoteIds, voteCountsById, voteCountsOf } from "./-history";

describe("voteCountsOf", () => {
  it("reads the counts, abstentions and blank together", () => {
    expect(
      voteCountsOf({
        method: "vote",
        voteId: "v1",
        inFavor: 12,
        against: 14,
        abstentions: 2,
        blank: 1,
      }),
    ).toEqual({ inFavor: 12, against: 14, abstentions: 3 });
  });

  it("is null without counts", () => {
    expect(voteCountsOf({ method: "assent" })).toBeNull();
    expect(voteCountsOf(null)).toBeNull();
    expect(voteCountsOf({ inFavor: "12", against: 3 })).toBeNull();
  });
});

describe("annulledVoteIds", () => {
  it("collects the votes reopenings annulled", () => {
    const ids = annulledVoteIds([
      { type: "amendment_rejected", payload: { voteId: "v1" } },
      {
        type: "amendment_reopened",
        payload: { previousStatus: "rejected", voidedVoteId: "v1" },
      },
      { type: "amendment_reopened", payload: { previousStatus: "approved" } },
      { type: "amendment_approved", payload: { voteId: "v2" } },
    ]);
    expect([...ids]).toEqual(["v1"]);
  });
});

describe("voteCountsById", () => {
  it("maps each decision vote to its counts", () => {
    const byId = voteCountsById([
      {
        type: "amendment_rejected",
        payload: { voteId: "v1", inFavor: 12, against: 14, abstentions: 3 },
      },
      {
        type: "amendment_approved",
        payload: { voteId: "v2", inFavor: 15, against: 12, abstentions: 2 },
      },
      { type: "amendment_approved", payload: { method: "assent" } },
      {
        type: "vote_recorded",
        payload: { voteId: "v3", inFavor: 1, against: 0 },
      },
    ]);
    expect(byId.get("v1")).toEqual({
      inFavor: 12,
      against: 14,
      abstentions: 3,
    });
    expect(byId.get("v2")).toEqual({
      inFavor: 15,
      against: 12,
      abstentions: 2,
    });
    expect(byId.size).toBe(2);
  });
});
