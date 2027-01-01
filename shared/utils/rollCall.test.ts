import { describe, expect, it } from "vitest";
import { DEFAULT_ASSEMBLY_SETTINGS } from "../constants/domain";
import { tallyHeadcount } from "./headcount";
import {
  resolveRollCall,
  rollCallCounts,
  rollCallVoters,
  type RollCallChoice,
} from "./rollCall";
import { computeVoteOutcome } from "./votes";

const voters = [
  { memberId: "a", acronym: "CEUM", name: "Consejo A", delegate: null },
  { memberId: "b", acronym: "CEUPV", name: "Consejo B", delegate: null },
  {
    memberId: "c",
    acronym: "CEUIB",
    name: "Consejo C",
    delegate: { id: "b", acronym: "CEUPV" },
  },
];

describe("resolveRollCall", () => {
  it("records every voter in the headcount's order", () => {
    const result = resolveRollCall(voters, [
      { memberId: "c", choice: "against" },
      { memberId: "b", choice: "not_voting" },
      { memberId: "a", choice: "in_favor" },
    ]);
    expect("ballots" in result && result.ballots).toEqual([
      expect.objectContaining({ memberId: "a", choice: "in_favor" }),
      expect.objectContaining({ memberId: "b", choice: "not_voting" }),
      expect.objectContaining({
        memberId: "c",
        choice: "against",
        delegate: { id: "b", acronym: "CEUPV" },
      }),
    ]);
  });

  it("refuses a roll call that leaves a voter out, naming each", () => {
    expect(
      resolveRollCall(voters, [{ memberId: "b", choice: "in_favor" }]),
    ).toEqual({
      problem: { reason: "missing_ballots", memberIds: ["a", "c"] },
    });
    expect(resolveRollCall(voters, [])).toEqual({
      problem: { reason: "missing_ballots", memberIds: ["a", "b", "c"] },
    });
  });

  it("refuses strangers, repeats and choices the vote does not take", () => {
    expect(
      resolveRollCall(voters, [{ memberId: "x", choice: "in_favor" }]),
    ).toEqual({
      problem: { reason: "unknown_member", memberId: "x" },
    });
    expect(
      resolveRollCall(voters, [
        { memberId: "a", choice: "in_favor" },
        { memberId: "a", choice: "against" },
      ]),
    ).toEqual({ problem: { reason: "repeated_member", memberId: "a" } });
    // An option outside a vote between alternatives, in favour inside one.
    expect(
      resolveRollCall(voters, [{ memberId: "a", choice: "option", option: 0 }]),
    ).toEqual({ problem: { reason: "bad_choice", memberId: "a" } });
    expect(
      resolveRollCall(voters, [{ memberId: "a", choice: "in_favor" }], 2),
    ).toEqual({ problem: { reason: "bad_choice", memberId: "a" } });
    expect(
      resolveRollCall(
        voters,
        [{ memberId: "a", choice: "option", option: 2 }],
        2,
      ),
    ).toEqual({ problem: { reason: "bad_choice", memberId: "a" } });
  });
});

describe("rollCallCounts", () => {
  it("counts each choice, and each option between alternatives", () => {
    expect(
      rollCallCounts([
        { choice: "in_favor", option: null },
        { choice: "in_favor", option: null },
        { choice: "against", option: null },
        { choice: "abstention", option: null },
        { choice: "not_voting", option: null },
      ]),
    ).toEqual({
      inFavor: 2,
      against: 1,
      abstentions: 1,
      notCast: 1,
      options: [],
      present: 5,
    });
    expect(
      rollCallCounts(
        [
          { choice: "option", option: 1 },
          { choice: "option", option: 0 },
          { choice: "option", option: 1 },
        ],
        2,
      ).options,
    ).toEqual([1, 2]);
  });
});

describe("rollCallVoters", () => {
  it("keeps the voting entries, with their delegate", () => {
    expect(
      rollCallVoters([
        {
          member: { id: "a", acronym: "CEUM", name: "A" },
          mark: "present",
          delegate: null,
          voting: true,
        },
        {
          member: { id: "s", acronym: "SECT", name: "S" },
          mark: "present",
          delegate: null,
          voting: false,
        },
        {
          member: { id: "c", acronym: "CEUIB", name: "C" },
          mark: "delegated",
          delegate: { id: "a", acronym: "CEUM" },
          voting: true,
        },
      ]).map((voter) => [voter.acronym, voter.delegate?.acronym ?? null]),
    ).toEqual([
      ["CEUM", null],
      ["CEUIB", "CEUM"],
    ]);
  });

  /** A headcount of asociados: who is in the room, and who delegates in whom. */
  function headcount(present: string[], delegated: Record<string, string>) {
    const member = (id: string) => ({
      id,
      acronym: id.toUpperCase(),
      name: id,
    });
    const entries = [
      ...present.map((id) => ({
        member: member(id),
        mark: "present" as const,
        delegate: null,
        voting: true,
      })),
      ...Object.entries(delegated).map(([id, delegate]) => ({
        member: member(id),
        mark: "delegated" as const,
        delegate: member(delegate),
        voting: true,
      })),
    ];
    const tally = tallyHeadcount(
      entries.map((entry) => ({
        memberId: entry.member.id,
        mark: entry.mark,
        delegateId: entry.delegate?.id ?? null,
      })),
      new Set(["a", "b", "c", "d", "e", "g"]),
    );
    return { entries, tally };
  }

  /** The vote as the server counts it, each voter with its choice. */
  function outcome(
    entries: ReturnType<typeof headcount>["entries"],
    choices: Record<string, RollCallChoice>,
    majority: "simple" | "absolute",
  ) {
    const called = rollCallVoters(entries);
    const result = resolveRollCall(
      called,
      called.map((voter) => ({
        memberId: voter.memberId,
        choice: choices[voter.memberId]!,
      })),
    );
    if (!("ballots" in result)) throw new Error(result.problem.reason);
    const counts = rollCallCounts(result.ballots);
    return {
      counts,
      result: computeVoteOutcome(counts, majority, DEFAULT_ASSEMBLY_SETTINGS)
        .result,
    };
  }

  const choices = {
    a: "in_favor",
    b: "in_favor",
    c: "in_favor",
    d: "against",
    e: "against",
  } as const;

  it("leaves out a delegated vote whose receiver is not in the room", () => {
    // A delegates in G, who is away: B and C in favour, D and E against.
    const { entries, tally } = headcount(["b", "c", "d", "e"], { a: "g" });
    expect(tally.uncounted).toEqual(new Set(["a"]));
    expect(rollCallVoters(entries).map((voter) => voter.memberId)).toEqual([
      "b",
      "c",
      "d",
      "e",
    ]);
    expect(rollCallVoters(entries)).toHaveLength(tally.present);

    // 2 to 2 is rejected; A's vote made it 3 to 2, approved.
    for (const majority of ["simple", "absolute"] as const) {
      const vote = outcome(entries, choices, majority);
      expect(vote.counts).toMatchObject({ inFavor: 2, against: 2, present: 4 });
      expect(vote.result).toBe("rejected");
    }
    // Its ballot is refused, like any stranger's.
    expect(
      resolveRollCall(rollCallVoters(entries), [
        { memberId: "a", choice: "in_favor" },
      ]),
    ).toEqual({ problem: { reason: "unknown_member", memberId: "a" } });
  });

  it("counts it again once the receiver is back", () => {
    const { entries, tally } = headcount(["b", "c", "d", "e", "g"], { a: "g" });
    expect(tally.present).toBe(6);
    expect(rollCallVoters(entries)).toHaveLength(6);
    const vote = outcome(entries, { ...choices, g: "not_voting" }, "simple");
    expect(vote.counts).toMatchObject({ inFavor: 3, against: 2, notCast: 1 });
    expect(vote.result).toBe("approved");
  });

  it("does not follow a chain: a receiver that delegated is not in the room", () => {
    const { entries, tally } = headcount(["b"], { a: "g", g: "b" });
    expect(rollCallVoters(entries).map((voter) => voter.memberId)).toEqual([
      "b",
      "g",
    ]);
    expect(rollCallVoters(entries)).toHaveLength(tally.present);
  });
});
