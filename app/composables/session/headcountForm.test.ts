import { describe, expect, it } from "vitest";
import type { HeadcountDto, HeadcountMemberDto } from "~~/shared/types/api";
import type { MemberKind } from "~~/shared/constants/domain";
import {
  guestFormFrom,
  guestIdsOf,
  headcountFormGuests,
  delegateOptions,
  headcountEntriesOf,
  headcountFormFrom,
  headcountFormMembers,
  headcountMovedOn,
  delegationsReceived,
  rebaseHeadcountForm,
  setHeadcountDelegate,
  setHeadcountPresent,
  type HeadcountForm,
} from "./headcountForm";

const member = (
  id: string,
  kind: MemberKind = "asociado",
  name = `Consejo ${id}`,
): HeadcountMemberDto => ({
  id,
  acronym: id.toUpperCase(),
  name,
  kind,
  university: null,
});

const members = ["c", "b", "a"].map((id) => member(id));

const previous: HeadcountDto = {
  id: "h1",
  eligible: 4,
  inRoom: 2,
  delegated: 1,
  present: 3,
  attending: 0,
  required: 2,
  quorum: true,
  note: null,
  takenAt: "2026-11-19T09:00:00.000Z",
  updatedAt: "2026-11-19T09:00:00.000Z",
  correctedAt: null,
  entries: [
    { member: member("a"), mark: "present", delegate: null, voting: true },
    {
      member: member("b"),
      mark: "delegated",
      delegate: member("a"),
      voting: true,
    },
    { member: member("x"), mark: "present", delegate: null, voting: true },
  ],
  guests: [{ userId: "u-ana", name: "Ana" }],
};

const formMembers = headcountFormMembers(members, null);

describe("headcount form", () => {
  it("starts from the previous count, for the members with a vote now", () => {
    const form = headcountFormFrom(formMembers, previous);
    expect(form).toEqual({
      a: { present: true, delegateId: null },
      b: { present: false, delegateId: "a" },
      c: { present: false, delegateId: null },
    });
    // In the order of the form: reverse alphabetical, so b before a.
    expect(headcountEntriesOf(form)).toEqual([
      { memberId: "b", mark: "delegated", delegateId: "a" },
      { memberId: "a", mark: "present" },
    ]);
  });

  it("keeps a corrected count's members that no longer have a vote", () => {
    expect(
      headcountFormMembers(members, previous).map((item) => item.id),
    ).toEqual(["x", "c", "b", "a"]);
  });

  it("lists asociados, then sectorials, each in reverse alphabetical order", () => {
    const list = headcountFormMembers(
      [
        member("s1", "sectorial", "Asociación de Química"),
        member("s2", "sectorial", "Reunión de Informática"),
        {
          ...member("c1", "asociado", "Consejo de Estudiantes"),
          university: "Universidad de Almería",
        },
        {
          ...member("c2", "asociado", "Consejo de Estudiantes"),
          university: "Universidad de Zaragoza",
        },
        member("d1", "asociado", "Delegación de Alumnos"),
      ],
      null,
    );
    expect(list.map((item) => [item.id, item.voting])).toEqual([
      ["d1", true],
      ["c2", true],
      ["c1", true],
      ["s2", false],
      ["s1", false],
    ]);
  });

  it("keeps a corrected count's own idea of who voted", () => {
    const target: HeadcountDto = {
      ...previous,
      entries: [
        // A sectorial now that voted then, and an asociado now listed without a vote.
        {
          member: member("old", "sectorial"),
          mark: "present",
          delegate: null,
          voting: true,
        },
        { member: member("a"), mark: "present", delegate: null, voting: false },
      ],
    };
    const list = headcountFormMembers(members, target);
    expect(list.find((item) => item.id === "old")?.voting).toBe(true);
    expect(list.find((item) => item.id === "a")?.voting).toBe(false);
  });

  it("never carries a delegation of a member without a vote", () => {
    const list = headcountFormMembers(
      [...members, member("s", "sectorial")],
      null,
    );
    const form = headcountFormFrom(list, {
      ...previous,
      entries: [
        {
          member: member("s", "sectorial"),
          mark: "delegated",
          delegate: member("a"),
          voting: false,
        },
      ],
    });
    expect(form.s).toEqual({ present: false, delegateId: null });
  });

  it("offers delegates that hold no delegation, those in the room first", () => {
    const order = ["a", "b", "c", "d"];
    let form: HeadcountForm = {
      ...headcountFormFrom(formMembers, previous),
      d: { present: true, delegateId: null },
    };
    // a already receives b's vote; b delegates its own.
    expect(delegateOptions(form, "c", order)).toEqual(["d"]);
    // b keeps its own receiver on offer.
    expect(delegateOptions(form, "b", order)).toEqual(["a", "d", "c"]);
    form = setHeadcountPresent(form, "d", false);
    expect(delegateOptions(form, "c", order)).toEqual(["d"]);
  });

  it("keeps a delegation when its receiver leaves the room", () => {
    const form = setHeadcountPresent(
      headcountFormFrom(formMembers, previous),
      "a",
      false,
    );
    expect(form.b).toEqual({ present: false, delegateId: "a" });
    expect(delegationsReceived(form).get("a")).toBe("b");
  });

  it("drops a member's delegation once it is in the room", () => {
    let form = setHeadcountDelegate(
      headcountFormFrom(formMembers, previous),
      "c",
      "a",
    );
    expect(form.c).toEqual({ present: false, delegateId: "a" });
    form = setHeadcountPresent(form, "c", true);
    expect(form.c).toEqual({ present: true, delegateId: null });
  });

  it("lists the guests by name, a corrected count's own among them", () => {
    const guests = headcountFormGuests(
      [
        { userId: "u-ana", name: "Ana" },
        { userId: "u-zoe", name: "Zoe" },
      ],
      {
        ...previous,
        guests: [
          { userId: "u-old", name: "Berta" },
          // A deleted account is not offered: its entry stays.
          { userId: null, name: "Borrada" },
        ],
      },
    );
    expect(guests.map((guest) => guest.name)).toEqual(["Zoe", "Berta", "Ana"]);
  });

  it("starts the guests from the previous count", () => {
    const guests = headcountFormGuests(
      [
        { userId: "u-ana", name: "Ana" },
        { userId: "u-zoe", name: "Zoe" },
      ],
      null,
    );
    const form = guestFormFrom(guests, previous);
    expect(form).toEqual({ "u-zoe": false, "u-ana": true });
    expect(guestIdsOf(form)).toEqual(["u-ana"]);
  });
});

describe("rebaseHeadcountForm", () => {
  const row = (present: boolean, delegateId: string | null = null) => ({
    present,
    delegateId,
  });
  const base = {
    form: { a: row(true), b: row(false, "a"), c: row(false) },
    guests: { ana: false, luis: true },
    note: "",
  };

  it("puts this device's changes over someone else's correction", () => {
    // This device marked c in the room and wrote a note.
    const mine = {
      form: { ...base.form, c: row(true) },
      guests: base.guests,
      note: "Llega tarde",
    };
    // Someone else took b's delegation away and marked Ana in.
    const theirs = {
      form: { ...base.form, b: row(false) },
      guests: { ana: true, luis: true },
      note: "",
    };
    expect(rebaseHeadcountForm(base, mine, theirs)).toEqual({
      form: { a: row(true), b: row(false), c: row(true) },
      guests: { ana: true, luis: true },
      note: "Llega tarde",
      clashes: [],
    });
  });

  it("keeps their correction where this device changed nothing", () => {
    const theirs = {
      form: { a: row(false), b: row(true), c: row(false) },
      guests: { ana: false, luis: false },
      note: "Corregido",
    };
    expect(rebaseHeadcountForm(base, base, theirs)).toEqual({
      ...theirs,
      clashes: [],
    });
  });

  it("names the members both changed, each its own way, and keeps this device's", () => {
    const mine = { ...base, form: { ...base.form, b: row(true) } };
    const theirs = { ...base, form: { ...base.form, b: row(false, "c") } };
    const merged = rebaseHeadcountForm(base, mine, theirs);
    expect(merged.form.b).toEqual(row(true));
    expect(merged.clashes).toEqual(["b"]);
    // The same change on both sides is no clash.
    expect(rebaseHeadcountForm(base, mine, mine).clashes).toEqual([]);
  });

  it("follows the members the newer copy lists", () => {
    const mine = { ...base, form: { ...base.form, c: row(true) } };
    const theirs = {
      ...base,
      form: { a: row(true), b: row(false), d: row(true) },
    };
    expect(rebaseHeadcountForm(base, mine, theirs).form).toEqual({
      a: row(true),
      b: row(false),
      d: row(true),
    });
  });
});

describe("headcountMovedOn", () => {
  const sent = { id: "h1", updatedAt: "2026-11-20T10:00:00.000Z" };
  const copy = (updatedAt: string) =>
    ({ id: "h1", updatedAt }) as unknown as HeadcountDto;

  it("is true when the list holds a newer copy of the count", () => {
    expect(headcountMovedOn([copy("2026-11-20T10:05:00.000Z")], sent)).toBe(
      true,
    );
  });

  it("is false for a 409 on a count nobody else saved since", () => {
    // The session is not open: the copy read again is the same one.
    expect(headcountMovedOn([copy(sent.updatedAt)], sent)).toBe(false);
    expect(headcountMovedOn([], sent)).toBe(false);
    expect(headcountMovedOn(undefined, sent)).toBe(false);
  });
});
