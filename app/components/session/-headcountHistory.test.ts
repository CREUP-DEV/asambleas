import { describe, expect, it } from "vitest";
import type {
  HeadcountMemberDto,
  HeadcountVersionDto,
} from "~~/shared/types/api";
import { headcountCorrections, historyMembers } from "./-headcountHistory";

const member = (id: string): HeadcountMemberDto => ({
  id,
  acronym: id.toUpperCase(),
  name: `Consejo ${id}`,
  kind: "asociado",
  university: null,
});

const version = (
  patch: Partial<HeadcountVersionDto> = {},
): HeadcountVersionDto => ({
  from: "2026-11-20T10:00:00.000Z",
  until: null,
  byName: "Mesa One",
  impersonatedBy: null,
  inRoom: 2,
  delegated: 1,
  present: 3,
  quorum: true,
  note: null,
  entries: [
    { member: member("a"), mark: "present", delegate: null, voting: true },
    { member: member("b"), mark: "present", delegate: null, voting: true },
    {
      member: member("c"),
      mark: "delegated",
      delegate: member("a"),
      voting: true,
    },
  ],
  guests: [{ userId: "u1", name: "Guest" }],
  ...patch,
});

describe("headcountCorrections", () => {
  it("lists nothing for a count never corrected", () => {
    expect(headcountCorrections({ versions: [version()] })).toEqual([]);
  });

  it("gives each correction newest first, with its author and changes", () => {
    const first = version({ until: "2026-11-20T10:05:00.000Z" });
    const second = version({
      from: "2026-11-20T10:05:00.000Z",
      until: "2026-11-20T10:09:00.000Z",
      byName: "Mesa Two",
      // c now delegates to b: the same figures.
      entries: [
        { member: member("a"), mark: "present", delegate: null, voting: true },
        { member: member("b"), mark: "present", delegate: null, voting: true },
        {
          member: member("c"),
          mark: "delegated",
          delegate: member("b"),
          voting: true,
        },
      ],
    });
    const third = version({
      from: "2026-11-20T10:09:00.000Z",
      byName: "Mesa Three",
      impersonatedBy: { id: "admin", name: "Admin" },
      inRoom: 1,
      present: 2,
      note: "Tras la pausa",
      entries: [
        { member: member("a"), mark: "present", delegate: null, voting: true },
        {
          member: member("c"),
          mark: "delegated",
          delegate: member("a"),
          voting: true,
        },
      ],
      guests: [],
    });
    const corrections = headcountCorrections({
      versions: [first, second, third],
    });
    expect(corrections.map((correction) => correction.at)).toEqual([
      "2026-11-20T10:09:00.000Z",
      "2026-11-20T10:05:00.000Z",
    ]);
    const [latest, earlier] = corrections;
    expect(latest).toMatchObject({
      byName: "Mesa Three",
      impersonatedBy: { id: "admin", name: "Admin" },
      guestsRemoved: [{ userId: "u1", name: "Guest" }],
      guestsAdded: [],
      note: { from: null, to: "Tras la pausa" },
      figures: {
        from: { present: 3, delegated: 1 },
        to: { present: 2, delegated: 1 },
      },
    });
    expect(latest!.members.map((change) => change.memberId)).toEqual([
      "b",
      "c",
    ]);
    expect(earlier).toMatchObject({
      byName: "Mesa Two",
      impersonatedBy: null,
      figures: null,
      note: null,
      members: [
        {
          memberId: "c",
          from: { mark: "delegated", delegateMemberId: "a" },
          to: { mark: "delegated", delegateMemberId: "b" },
        },
      ],
    });
  });
});

describe("historyMembers", () => {
  it("names every member and delegate any version lists", () => {
    const ids = [...historyMembers({ versions: [version()] }).keys()].sort();
    expect(ids).toEqual(["a", "b", "c"]);
  });
});
