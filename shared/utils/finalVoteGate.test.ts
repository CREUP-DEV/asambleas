import { describe, expect, it } from "vitest";
import type { AmendmentStatus } from "../constants/domain";
import {
  FINAL_VOTE_LAPSE_REASON,
  finalVoteAction,
  finalVoteGate,
  finalVoteLapsesToRestore,
} from "./finalVoteGate";

const row = (
  status: AmendmentStatus,
  validated: boolean,
  published: boolean,
) => ({ status, validated, published });

describe("finalVoteAction", () => {
  it("lapses what was presented and never validated, published or not", () => {
    expect(finalVoteAction(row("submitted", false, false))).toEqual({
      kind: "lapse",
    });
  });

  it("blocks a validated amendment nobody else can read yet", () => {
    expect(finalVoteAction(row("submitted", true, false))).toEqual({
      kind: "block",
      cause: "unpublished",
    });
  });

  it("blocks one approved after its validation and before its publication", () => {
    // Accepted by the main presenter under «incorporar las aceptadas» as
    // soon as the Secretaría validated it.
    expect(finalVoteAction(row("approved", true, false))).toEqual({
      kind: "block",
      cause: "unpublished",
    });
    expect(finalVoteAction(row("approved", true, true))).toBeNull();
    // Never validated (a row from before validation existed): nobody could
    // publish it, so it does not hold the vote back for good.
    expect(finalVoteAction(row("approved", false, false))).toBeNull();
  });

  it("blocks a published amendment still undecided", () => {
    expect(finalVoteAction(row("submitted", true, true))).toEqual({
      kind: "block",
      cause: "undecided",
    });
  });

  it("leaves drafts and what never reaches the text as they are", () => {
    for (const status of [
      "draft",
      "rejected",
      "withdrawn",
      "inadmissible",
      "lapsed",
      "transacted",
    ] as const) {
      for (const validated of [false, true]) {
        for (const published of [false, true]) {
          expect(finalVoteAction(row(status, validated, published))).toBe(null);
        }
      }
    }
  });
});

describe("finalVoteGate", () => {
  it("splits the amendments into what blocks and what lapses, in order", () => {
    expect(
      finalVoteGate([
        { id: "a", ...row("submitted", true, true) },
        { id: "b", ...row("submitted", false, false) },
        { id: "c", ...row("approved", true, false) },
        { id: "d", ...row("approved", true, true) },
        { id: "e", ...row("draft", false, false) },
        { id: "f", ...row("submitted", true, false) },
        { id: "g", ...row("submitted", false, false) },
      ]),
    ).toEqual({
      blocking: [
        { id: "a", cause: "undecided" },
        { id: "c", cause: "unpublished" },
        { id: "f", cause: "unpublished" },
      ],
      lapsing: ["b", "g"],
    });
    expect(finalVoteGate([])).toEqual({ blocking: [], lapsing: [] });
  });
});

describe("finalVoteLapsesToRestore", () => {
  const lapse = (entityId: string, voteId: string, reason = "final_vote") => ({
    entityId,
    payload: { reason, voteId },
  });

  it("brings back only what that vote lapsed and is still lapsed", () => {
    expect(FINAL_VOTE_LAPSE_REASON).toBe("final_vote");
    const statuses = new Map<string, AmendmentStatus>([
      ["a", "lapsed"],
      ["b", "lapsed"],
      ["c", "submitted"],
      ["d", "lapsed"],
      ["e", "lapsed"],
    ]);
    expect(
      finalVoteLapsesToRestore(
        [
          lapse("a", "v2"),
          // Lapsed by an earlier final vote, since annulled.
          lapse("b", "v1"),
          // Lapsed by this vote, changed since by something else.
          lapse("c", "v2"),
          // Lapsed by the Mesa, not by the vote.
          lapse("d", "v2", "sources_transacted"),
          lapse("e", "v2"),
          lapse("a", "v2"),
          // Gone.
          lapse("x", "v2"),
        ],
        "v2",
        statuses,
      ),
    ).toEqual(["a", "e"]);
  });
});
