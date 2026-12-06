import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ASSEMBLY_SETTINGS } from "~~/shared/constants/domain";
import type { HeadcountDto, VoteInput } from "~~/shared/types/api";
import { computeVoteOutcome } from "~~/shared/utils/votes";
import { db } from "../../db";
import { headcounts } from "../../db/schema";
import { canManageDocuments, canModerate, type Actor } from "./actor";
import {
  attendedGuests,
  attendedMemberIds,
  fillPresent,
  headcountsForReader,
  loadAttendance,
  requireAttendanceReader,
  withHeadcount,
} from "./headcounts";

vi.mock("../../db", () => ({ db: { select: vi.fn() } }));
vi.mock("./events", () => ({ recordEvent: vi.fn() }));
vi.mock("./actor", () => ({
  canManageDocuments: vi.fn(),
  canModerate: vi.fn(),
}));

const latest = { id: "count-1", present: 30 };
const vote: VoteInput = {
  method: "show_of_hands",
  inFavor: 19,
  against: 8,
  abstentions: 3,
};

describe("fillPresent", () => {
  it("fills the members present from the latest count by default", () => {
    expect(fillPresent(vote, latest, DEFAULT_ASSEMBLY_SETTINGS)).toEqual({
      vote: { ...vote, present: 30 },
      headcountId: "count-1",
    });
    expect(
      fillPresent({ ...vote, present: null }, latest, DEFAULT_ASSEMBLY_SETTINGS)
        .vote.present,
    ).toBe(30);
  });

  it("keeps a figure typed for the vote, zero included", () => {
    for (const present of [32, 0]) {
      expect(
        fillPresent({ ...vote, present }, latest, DEFAULT_ASSEMBLY_SETTINGS),
      ).toEqual({ vote: { ...vote, present }, headcountId: "count-1" });
    }
  });

  it("records the count but fills nothing on the valid votes", () => {
    expect(fillPresent(vote, latest, { denominator: "valid_votes" })).toEqual({
      vote,
      headcountId: "count-1",
    });
  });

  it("records nothing without a count or for assent", () => {
    expect(fillPresent(vote, null, DEFAULT_ASSEMBLY_SETTINGS)).toEqual({
      vote,
      headcountId: null,
    });
    const assent: VoteInput = { method: "assent" };
    expect(fillPresent(assent, latest, DEFAULT_ASSEMBLY_SETTINGS)).toEqual({
      vote: assent,
      headcountId: null,
    });
  });

  it("gives the vote the count's base for its majority", () => {
    // 19 of 25 valid votes would pass two thirds (17); of the 30 present
    // it takes 20, and the five who did not vote count against.
    const typed: VoteInput = { ...vote, against: 4, abstentions: 2 };
    const filled = fillPresent(typed, latest, DEFAULT_ASSEMBLY_SETTINGS).vote;
    const outcome = computeVoteOutcome(
      {
        inFavor: filled.inFavor ?? 0,
        against: filled.against ?? 0,
        abstentions: filled.abstentions ?? 0,
        present: filled.present,
      },
      "two_thirds",
      DEFAULT_ASSEMBLY_SETTINGS,
    );
    expect(outcome).toEqual({
      result: "rejected",
      threshold: 20,
      denominator: 30,
      inconsistent: false,
    });
  });
});

describe("withHeadcount", () => {
  /**
   * A transaction whose selects answer `rows`, whatever the chain, and
   * which notes the tables read.
   */
  const fakeTx = (rows: unknown[]) => {
    const tables: unknown[] = [];
    const node: unknown = new Proxy(
      {},
      {
        get: (_target, key) => {
          if (key === "then") {
            return (resolve: (value: unknown) => void) => resolve(rows);
          }
          if (key === "from") {
            return (table: unknown) => {
              tables.push(table);
              return node;
            };
          }
          return () => node;
        },
      },
    );
    return { tx: { select: () => node } as never, tables };
  };

  it("reads the latest headcount with the transaction it is given (CON-3)", async () => {
    vi.mocked(db.select).mockClear();
    const { tx, tables } = fakeTx([{ id: "count-2", present: 31 }]);
    await expect(
      withHeadcount("asm", vote, DEFAULT_ASSEMBLY_SETTINGS, tx),
    ).resolves.toEqual({
      vote: { ...vote, present: 31 },
      headcountId: "count-2",
    });
    expect(tables).toEqual([headcounts]);
    expect(db.select).not.toHaveBeenCalled();
  });

  it("checks a roll call's headcount with that transaction too", async () => {
    vi.mocked(db.select).mockClear();
    const { tx } = fakeTx([{ id: "count-2", present: 31 }]);
    await expect(
      withHeadcount(
        "asm",
        {
          method: "roll_call",
          ballots: [{ memberId: "m1", choice: "in_favor" }],
          rollCallHeadcountId: "count-1",
        },
        DEFAULT_ASSEMBLY_SETTINGS,
        tx,
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: "session.rollCall.errors.headcountChanged" },
    });
    expect(db.select).not.toHaveBeenCalled();
  });
});

describe("headcountsForReader", () => {
  const count = (id: string): HeadcountDto => ({
    id,
    eligible: 40,
    inRoom: 25,
    delegated: 5,
    present: 30,
    attending: 3,
    required: 21,
    quorum: true,
    note: null,
    takenAt: "2026-11-20T10:00:00.000Z",
    updatedAt: "2026-11-20T10:00:00.000Z",
    entries: [
      {
        member: {
          id: "m1",
          acronym: "CA",
          name: "Consejo A",
          kind: "asociado",
          university: null,
        },
        mark: "present",
        delegate: null,
        voting: true,
      },
    ],
    guests: [{ userId: "u1", name: "Guest" }],
  });
  const dtos = [count("h2"), count("h1")];

  it("gives the Mesa every count whole, which it corrects", () => {
    expect(headcountsForReader(dtos, true)).toEqual({
      headcounts: dtos,
      latest: dtos[0],
    });
  });

  it("gives the room who was counted in the latest count only", () => {
    const view = headcountsForReader(dtos, false);
    expect(view.latest).toBe(dtos[0]);
    expect(view.headcounts.map((item) => item.id)).toEqual(["h2", "h1"]);
    for (const item of view.headcounts) {
      expect(item.entries).toEqual([]);
      expect(item.guests).toEqual([]);
      // The figures stay, attending included.
      expect(item).toMatchObject({ present: 30, attending: 3, quorum: true });
    }
  });

  it("has no latest before the first count", () => {
    expect(headcountsForReader([], false)).toEqual({
      headcounts: [],
      latest: null,
    });
  });
});

describe("attendedMemberIds", () => {
  it("lists each member once, delegated ones and their delegates included", () => {
    expect(
      attendedMemberIds([
        { memberId: "m1", delegateMemberId: null },
        { memberId: "m2", delegateMemberId: "m1" },
        { memberId: "m1", delegateMemberId: null },
        { memberId: "m3", delegateMemberId: "m4" },
      ]),
    ).toEqual(["m1", "m2", "m3", "m4"]);
  });
});

describe("attendedGuests", () => {
  const none = { initials: null, university: null };

  it("lists each guest once, as the newest count named it, with its role now", () => {
    expect(
      attendedGuests([
        {
          userId: "u1",
          name: "Consejo Invitado",
          roleName: "Invitado",
          ...none,
        },
        { userId: "u2", name: "Persona Garantías", roleName: "CdG", ...none },
        { userId: "u1", name: "Old Name", roleName: "Invitado", ...none },
        {
          userId: "u3",
          name: "Asuntos Internacionales",
          roleName: "CAI",
          ...none,
        },
        // Its role changed since, or the account is gone.
        { userId: "u4", name: "Antes Invitado", roleName: "Otro", ...none },
        { userId: null, name: "Borrada", roleName: null, ...none },
        { userId: null, name: "Borrada", roleName: null, ...none },
      ]).map(({ userId, name, role }) => ({ userId, name, role })),
    ).toEqual([
      { userId: "u2", name: "Persona Garantías", role: "cdg" },
      { userId: "u1", name: "Consejo Invitado", role: "invitado" },
      { userId: null, name: "Borrada", role: "invitado" },
      { userId: "u3", name: "Asuntos Internacionales", role: "cai" },
      { userId: "u4", name: "Antes Invitado", role: "invitado" },
    ]);
  });

  it("gives an invited council its Intranet initials and university", () => {
    expect(
      attendedGuests([
        {
          userId: "u1",
          name: "Consejo de Estudiantes Universidad de Ejemplo",
          roleName: "Invitado",
          initials: " CEX ",
          university: "Universidad de Ejemplo",
        },
        {
          userId: "u2",
          name: "Persona",
          roleName: "CdG",
          initials: "",
          university: null,
        },
      ]),
    ).toEqual([
      {
        userId: "u2",
        name: "Persona",
        role: "cdg",
        acronym: null,
        university: null,
      },
      {
        userId: "u1",
        name: "Consejo de Estudiantes Universidad de Ejemplo",
        role: "invitado",
        acronym: "CEX",
        university: "Universidad de Ejemplo",
      },
    ]);
  });
});

describe("requireAttendanceReader", () => {
  const actor = {} as Actor;

  it("lets the Secretaría (document:manage) and the Mesa read it", () => {
    vi.mocked(canManageDocuments).mockReturnValue(true);
    vi.mocked(canModerate).mockReturnValue(false);
    expect(() => requireAttendanceReader(actor)).not.toThrow();
    vi.mocked(canManageDocuments).mockReturnValue(false);
    vi.mocked(canModerate).mockReturnValue(true);
    expect(() => requireAttendanceReader(actor)).not.toThrow();
  });

  it("refuses anyone else", () => {
    vi.mocked(canManageDocuments).mockReturnValue(false);
    vi.mocked(canModerate).mockReturnValue(false);
    expect(() => requireAttendanceReader(actor)).toThrow(
      expect.objectContaining({ statusCode: 403 }),
    );
  });
});

describe("loadAttendance", () => {
  /** A query builder whose every step returns itself and awaits to `rows`. */
  function query(rows: unknown[]) {
    const chain: Record<string, unknown> = {};
    for (const step of ["from", "innerJoin", "leftJoin", "where", "orderBy"]) {
      chain[step] = () => chain;
    }
    chain.then = (resolve: (value: unknown[]) => unknown) => resolve(rows);
    return chain;
  }

  it("lists who any count found, in the room or delegated, in roll-call order", async () => {
    vi.mocked(db.select)
      .mockReturnValueOnce(
        query([
          { headcountId: "h1", memberId: "a1", delegateMemberId: null },
          { headcountId: "h1", memberId: "s1", delegateMemberId: null },
          { headcountId: "h2", memberId: "a2", delegateMemberId: "a1" },
          { headcountId: "h2", memberId: "a1", delegateMemberId: null },
          // A count with nobody in it still counts as taken.
          { headcountId: "h3", memberId: null, delegateMemberId: null },
        ]) as never,
      )
      .mockReturnValueOnce(
        query([
          {
            id: "s1",
            acronym: "SEC",
            name: "Asociación Sectorial",
            kind: "sectorial",
            university: null,
          },
          {
            id: "a1",
            acronym: "CEA1",
            name: "Consejo de Estudiantes",
            kind: "asociado",
            university: "Universidad A",
          },
          {
            id: "a2",
            acronym: "CEB2",
            name: "Consejo de Estudiantes",
            kind: "asociado",
            university: "Universidad B",
          },
        ]) as never,
      )
      .mockReturnValueOnce(
        query([
          {
            userId: "u1",
            name: "Guest One",
            roleName: "Invitado",
            initials: "GO",
            university: null,
          },
        ]) as never,
      );
    const dto = await loadAttendance({ id: "as1" });
    expect(dto.headcounts).toBe(3);
    expect(dto.guests).toEqual([
      {
        userId: "u1",
        name: "Guest One",
        role: "invitado",
        acronym: "GO",
        university: null,
      },
    ]);
    // Asociados first (reverse alphabetical, as the roll is called), then
    // the sectorials.
    expect(dto.attendees.map((member) => member.id)).toEqual([
      "a2",
      "a1",
      "s1",
    ]);
    expect(dto.attendees[0]).toEqual({
      id: "a2",
      acronym: "CEB2",
      name: "Consejo de Estudiantes",
      kind: "asociado",
      university: "Universidad B",
    });
  });

  it("reads no members before the first count", async () => {
    vi.mocked(db.select)
      .mockReturnValueOnce(query([]) as never)
      .mockReturnValueOnce(query([]) as never);
    await expect(loadAttendance({ id: "as1" })).resolves.toEqual({
      headcounts: 0,
      attendees: [],
      guests: [],
    });
    // The entries and the guests: no member is looked up.
    expect(db.select).toHaveBeenCalledTimes(2);
  });
});
