import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ASSEMBLY_SETTINGS } from "~~/shared/constants/domain";
import {
  HEADCOUNT_TAKEN_REASON,
  ROLL_CALL_HEADCOUNT_CHANGED_REASON,
  ROLL_CALL_HEADCOUNT_REQUIRED_REASON,
  VOTE_HEADCOUNT_CHANGED_REASON,
} from "~~/shared/constants/errorReasons";
import type { HeadcountDto, VoteInput } from "~~/shared/types/api";
import { computeVoteOutcome } from "~~/shared/utils/votes";
import { db } from "../../db";
import {
  headcountEntries,
  headcountGuests,
  headcountRevisions,
  headcounts,
  members,
  users,
} from "../../db/schema";
import { canManageDocuments, canModerate, type Actor } from "./actor";
import { recordEvent } from "./events";
import { loadImpersonators } from "./impersonators";
import {
  attendedGuests,
  attendedMemberIds,
  fillPresent,
  headcountSeenHolds,
  headcountSnapshot,
  headcountVersions,
  headcountsForReader,
  loadAttendance,
  loadHeadcountHistory,
  readsWholeHeadcounts,
  recordHeadcount,
  requireAttendanceReader,
  updateHeadcount,
  withHeadcount,
  type HeadcountRevisionRead,
  type HeadcountSnapshot,
} from "./headcounts";
import type { AssemblyRow } from "./assemblies";

vi.mock("../../db", () => ({
  db: { select: vi.fn(), transaction: vi.fn() },
}));
vi.mock("./events", () => ({ recordEvent: vi.fn() }));
// visibility.ts takes the predicates from ./actorRules, which actor.ts
// re-exports: one set of mocks serves both.
const actorRules = vi.hoisted(() => ({
  canManageDocuments: vi.fn(),
  canModerate: vi.fn(),
}));
vi.mock("./actorRules", () => actorRules);
vi.mock("./actor", () => actorRules);
vi.mock("./agendaWrites", () => ({
  lockAssembly: vi.fn(async () => ({ status: "in_session", type: "AGO" })),
}));
vi.mock("./calendarRulesStore", () => ({
  loadCalendarRules: vi.fn(async () => ({})),
}));
// impersonatedByFor stays real: who may see the Admin is what is tested.
vi.mock("./impersonators", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./impersonators")>()),
  loadImpersonators: vi.fn(async () => new Map()),
}));

const latest = { id: "count-1", present: 30 };
const vote: VoteInput = {
  method: "show_of_hands",
  inFavor: 19,
  against: 8,
  abstentions: 3,
};

describe("fillPresent with the count the form showed (CON-3)", () => {
  it("refuses when another count would be the base, and drops the token otherwise", () => {
    const refusal = (() => {
      try {
        fillPresent(
          { ...vote, expectedHeadcountId: "count-0" },
          latest,
          DEFAULT_ASSEMBLY_SETTINGS,
        );
      } catch (error) {
        return error;
      }
    })();
    expect(refusal).toMatchObject({
      statusCode: 409,
      data: { reason: VOTE_HEADCOUNT_CHANGED_REASON },
    });
    expect(
      fillPresent(
        { ...vote, expectedHeadcountId: "count-1" },
        latest,
        DEFAULT_ASSEMBLY_SETTINGS,
      ),
    ).toEqual({ vote: { ...vote, present: 30 }, headcountId: "count-1" });
  });

  it("refuses a form that showed no count once one is taken", () => {
    expect(() =>
      fillPresent(
        { ...vote, expectedHeadcountId: null },
        latest,
        DEFAULT_ASSEMBLY_SETTINGS,
      ),
    ).toThrow();
    expect(
      fillPresent(
        { ...vote, expectedHeadcountId: null },
        null,
        DEFAULT_ASSEMBLY_SETTINGS,
      ),
    ).toEqual({ vote, headcountId: null });
  });

  it("never refuses a vote that takes nothing from the count", () => {
    const stale = { ...vote, expectedHeadcountId: "count-0" };
    expect(
      fillPresent({ ...stale, present: 28 }, latest, DEFAULT_ASSEMBLY_SETTINGS),
    ).toEqual({ vote: { ...vote, present: 28 }, headcountId: "count-1" });
    expect(fillPresent(stale, latest, { denominator: "valid_votes" })).toEqual({
      vote,
      headcountId: "count-1",
    });
    expect(
      fillPresent(
        { method: "assent", expectedHeadcountId: "count-0" },
        latest,
        DEFAULT_ASSEMBLY_SETTINGS,
      ),
    ).toEqual({ vote: { method: "assent" }, headcountId: null });
  });
});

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
      withHeadcount(tx, "asm", vote, DEFAULT_ASSEMBLY_SETTINGS),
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
    const refusal = await withHeadcount(
      tx,
      "asm",
      {
        method: "roll_call",
        ballots: [{ memberId: "m1", choice: "in_favor" }],
        rollCallHeadcountId: "count-1",
      },
      DEFAULT_ASSEMBLY_SETTINGS,
    ).catch((error: unknown) => error);
    expect(refusal).toMatchObject({
      statusCode: 409,
      data: { reason: ROLL_CALL_HEADCOUNT_CHANGED_REASON },
    });
    // The page words it from the reason: no `messageKey` comes with it.
    expect((refusal as { data: object }).data).not.toHaveProperty("messageKey");
    expect(db.select).not.toHaveBeenCalled();
  });

  it("never records a registered vote on typed counts", async () => {
    const typed: VoteInput = { method: "roll_call", inFavor: 9, against: 1 };
    // Without a headcount there is nobody to call.
    await expect(
      withHeadcount(fakeTx([]).tx, "asm", typed, DEFAULT_ASSEMBLY_SETTINGS),
    ).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: ROLL_CALL_HEADCOUNT_REQUIRED_REASON },
    });
  });

  it("refuses a roll call whose voters are not the count's present", async () => {
    const reads = [
      [{ id: "count-2", present: 2 }],
      [
        {
          member: { id: "m1", acronym: "M1", name: "M1", kind: "asociado" },
          mark: "present",
          voting: true,
          delegateMemberId: null,
        },
      ],
    ];
    const tx = {
      select: () =>
        (fakeTx(reads.shift()!).tx as { select: () => unknown }).select(),
    } as never;
    await expect(
      withHeadcount(
        tx,
        "asm",
        {
          method: "roll_call",
          ballots: [{ memberId: "m1", choice: "in_favor" }],
        },
        DEFAULT_ASSEMBLY_SETTINGS,
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: ROLL_CALL_HEADCOUNT_REQUIRED_REASON },
    });
  });

  it("refuses a vote based on a count that is no longer the latest (CON-3)", async () => {
    const { tx } = fakeTx([{ id: "count-2", present: 31 }]);
    const refusal = await withHeadcount(
      tx,
      "asm",
      { ...vote, expectedHeadcountId: "count-1" },
      DEFAULT_ASSEMBLY_SETTINGS,
    ).catch((error: unknown) => error);
    expect(refusal).toMatchObject({
      statusCode: 409,
      data: { reason: VOTE_HEADCOUNT_CHANGED_REASON },
    });
  });

  it("records a vote whose form showed the latest count, without the token", async () => {
    const { tx } = fakeTx([{ id: "count-2", present: 31 }]);
    await expect(
      withHeadcount(
        tx,
        "asm",
        { ...vote, expectedHeadcountId: "count-2" },
        DEFAULT_ASSEMBLY_SETTINGS,
      ),
    ).resolves.toEqual({
      vote: { ...vote, present: 31 },
      headcountId: "count-2",
    });
  });

  it("records a new count only when no other was saved since the form opened (CON-8)", async () => {
    vi.mocked(canModerate).mockReturnValue(true);
    const { tx } = fakeTx([{ id: "count-2", present: 31 }]);
    const inTx = (async (run: (tx: never) => unknown) => run(tx)) as never;
    // One transaction per attempt below; nothing leaks into later tests.
    vi.mocked(db.transaction)
      .mockImplementationOnce(inTx)
      .mockImplementationOnce(inTx);
    const assembly = {
      id: "asm",
      status: "in_session",
      type: "AGO",
    } as unknown as AssemblyRow;
    const actor = { user: { id: "u1" } } as unknown as Actor;
    const events = vi.mocked(recordEvent).mock.calls.length;
    for (const expectedLatestId of ["count-1", null]) {
      const refusal = await recordHeadcount(actor, assembly, {
        entries: [],
        expectedLatestId,
      }).catch((error: unknown) => error);
      expect(refusal).toMatchObject({
        statusCode: 409,
        data: { reason: HEADCOUNT_TAKEN_REASON },
      });
    }
    expect(vi.mocked(recordEvent).mock.calls.length).toBe(events);
  });
});

describe("headcountSeenHolds", () => {
  it("checks nothing without a token", () => {
    expect(headcountSeenHolds(undefined, { id: "count-2" })).toBe(true);
    expect(headcountSeenHolds(undefined, null)).toBe(true);
  });

  it("holds while the latest is the count seen, or none was and none is", () => {
    expect(headcountSeenHolds("count-2", { id: "count-2" })).toBe(true);
    expect(headcountSeenHolds(null, null)).toBe(true);
  });

  it("fails on another count, a first one, or one gone", () => {
    expect(headcountSeenHolds("count-1", { id: "count-2" })).toBe(false);
    expect(headcountSeenHolds(null, { id: "count-1" })).toBe(false);
    expect(headcountSeenHolds("count-1", null)).toBe(false);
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
    updatedAt: "2026-11-20T10:05:00.000Z",
    correctedAt: "2026-11-20T10:05:00.000Z",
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
      // The figures stay, attending and when it was corrected included.
      expect(item).toMatchObject({
        present: 30,
        attending: 3,
        quorum: true,
        correctedAt: "2026-11-20T10:05:00.000Z",
      });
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

describe("readsWholeHeadcounts (HOJ-8)", () => {
  const actor = {} as Actor;

  it("gives the Mesa the counts whole, with the roll call", () => {
    vi.mocked(canModerate).mockReturnValue(true);
    expect(readsWholeHeadcounts(actor, false)).toBe(true);
  });

  it("answers the live view as the room, the Mesa included", () => {
    vi.mocked(canModerate).mockReturnValue(true);
    expect(readsWholeHeadcounts(actor, true)).toBe(false);
    vi.mocked(canModerate).mockReturnValue(false);
    expect(readsWholeHeadcounts(actor, true)).toBe(false);
    expect(readsWholeHeadcounts(actor, false)).toBe(false);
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

const asociado = (id: string, acronym: string) => ({
  id,
  acronym,
  name: `Consejo ${acronym}`,
  kind: "asociado" as const,
  university: null,
});

describe("headcountSnapshot", () => {
  it("copies the figures, the note, every entry and every guest", () => {
    expect(
      headcountSnapshot(
        { inRoom: 2, delegated: 1, present: 3, note: "Inicio" },
        [
          {
            memberId: "a1",
            mark: "present",
            delegateMemberId: null,
            voting: true,
          },
          {
            memberId: "a3",
            mark: "delegated",
            delegateMemberId: "a1",
            voting: true,
          },
          {
            memberId: "s1",
            mark: "present",
            delegateMemberId: null,
            voting: false,
          },
        ],
        [
          { userId: "u1", name: "Guest" },
          { userId: null, name: "Deleted" },
        ],
      ),
    ).toEqual({
      inRoom: 2,
      delegated: 1,
      present: 3,
      note: "Inicio",
      entries: [
        {
          memberId: "a1",
          mark: "present",
          delegateMemberId: null,
          voting: true,
        },
        {
          memberId: "a3",
          mark: "delegated",
          delegateMemberId: "a1",
          voting: true,
        },
        {
          memberId: "s1",
          mark: "present",
          delegateMemberId: null,
          voting: false,
        },
      ],
      guests: [
        { userId: "u1", name: "Guest" },
        { userId: null, name: "Deleted" },
      ],
    });
  });
});

describe("headcountVersions", () => {
  const row = { takenAt: new Date("2026-11-20T10:00:00Z"), required: 2 };
  const refs = new Map(
    [asociado("a1", "AAA"), asociado("a2", "BBB"), asociado("a3", "CCC")].map(
      (member) => [member.id, member],
    ),
  );
  const snapshot = (
    present: number,
    entries: HeadcountSnapshot["entries"],
  ): HeadcountSnapshot => ({
    inRoom: present,
    delegated: 0,
    present,
    note: null,
    entries,
    guests: [],
  });
  const here = (memberId: string) => ({
    memberId,
    mark: "present" as const,
    delegateMemberId: null,
    voting: true,
  });
  const revision = (
    state: HeadcountSnapshot,
    createdAt: string,
    byName: string,
  ): HeadcountRevisionRead => ({
    ...state,
    createdAt: new Date(createdAt),
    byName,
    impersonatedBy: null,
  });

  it("has one version in force, from the count taken, without corrections", () => {
    const versions = headcountVersions(
      row,
      "Mesa One",
      [],
      snapshot(2, [here("a1"), here("a2")]),
      refs,
    );
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      from: "2026-11-20T10:00:00.000Z",
      until: null,
      byName: "Mesa One",
      impersonatedBy: null,
      present: 2,
      quorum: true,
    });
    expect(versions[0]!.entries.map((entry) => entry.member.id)).toEqual([
      "a2",
      "a1",
    ]);
  });

  it("chains each revision's window to the correction that replaced it", () => {
    const versions = headcountVersions(
      row,
      "Mesa One",
      [
        revision(snapshot(1, [here("a1")]), "2026-11-20T10:05:00Z", "Mesa Two"),
        revision(
          snapshot(2, [here("a1"), here("a2")]),
          "2026-11-20T10:09:00Z",
          "Mesa Three",
        ),
      ],
      snapshot(3, [here("a1"), here("a2"), here("a3")]),
      refs,
    );
    expect(
      versions.map(({ from, until, byName, present, quorum }) => ({
        from,
        until,
        byName,
        present,
        quorum,
      })),
    ).toEqual([
      {
        from: "2026-11-20T10:00:00.000Z",
        until: "2026-11-20T10:05:00.000Z",
        byName: "Mesa One",
        present: 1,
        quorum: false,
      },
      {
        from: "2026-11-20T10:05:00.000Z",
        until: "2026-11-20T10:09:00.000Z",
        byName: "Mesa Two",
        present: 2,
        quorum: true,
      },
      {
        from: "2026-11-20T10:09:00.000Z",
        until: null,
        byName: "Mesa Three",
        present: 3,
        quorum: true,
      },
    ]);
  });

  it("names the Admin behind a correction made while impersonating", () => {
    const admin = { id: "admin", name: "Admin" };
    const versions = headcountVersions(
      row,
      null,
      [
        {
          ...revision(
            snapshot(1, [here("a1")]),
            "2026-11-20T10:05:00Z",
            "Mesa",
          ),
          impersonatedBy: admin,
        },
      ],
      snapshot(2, [here("a1"), here("a2")]),
      refs,
    );
    expect(versions[0]!.impersonatedBy).toBeNull();
    expect(versions[1]!.impersonatedBy).toEqual(admin);
  });
});

/** A query builder whose every step returns itself and awaits to `rows`. */
function chain(rows: unknown[]) {
  const node: Record<string, unknown> = {};
  for (const step of [
    "from",
    "innerJoin",
    "leftJoin",
    "where",
    "orderBy",
    "limit",
  ]) {
    node[step] = () => node;
  }
  node.then = (resolve: (value: unknown[]) => unknown) => resolve(rows);
  return node;
}

describe("loadHeadcountHistory", () => {
  const actor = { user: { id: "u-mesa" }, isAdmin: false } as Actor;

  it("refuses anyone but the readers of «Asistencia», before reading", async () => {
    vi.mocked(db.select).mockClear();
    vi.mocked(canManageDocuments).mockReturnValue(false);
    vi.mocked(canModerate).mockReturnValue(false);
    await expect(
      loadHeadcountHistory(actor, { id: "as1" }, "h1"),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(db.select).not.toHaveBeenCalled();
  });

  it("finds no count of another assembly", async () => {
    vi.mocked(canManageDocuments).mockReturnValue(true);
    vi.mocked(db.select).mockReturnValueOnce(chain([]) as never);
    await expect(
      loadHeadcountHistory(actor, { id: "as1" }, "h1"),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  const takenAt = new Date("2026-11-20T10:00:00Z");
  const keptAt = new Date("2026-11-20T10:05:00Z");
  const present = (memberId: string) => ({
    memberId,
    mark: "present",
    delegateMemberId: null,
    voting: true,
  });
  const member = (id: string) => ({
    id,
    acronym: id.toUpperCase(),
    name: `Council ${id}`,
    kind: "asociado",
    university: null,
  });

  /**
   * Answers loadHeadcountHistory's reads in order: the count, its revisions,
   * entries and guests, the first correction without a kept version, the
   * accounts it names and the members it lists.
   */
  function mockHistory(options: {
    untracked?: boolean;
    revisions?: unknown[];
    keyless?: Date[];
  }) {
    vi.mocked(canManageDocuments).mockReturnValue(true);
    vi.mocked(db.select).mockReset();
    for (const rows of [
      [
        {
          id: "h1",
          assemblyId: "as1",
          eligible: 3,
          inRoom: 1,
          delegated: 0,
          present: 1,
          required: 2,
          note: null,
          takenAt,
          takenByUserId: "u-taker",
          updatedAt: keptAt,
          correctedAt: keptAt,
          correctedUntracked: options.untracked ?? false,
        },
      ],
      options.revisions ?? [],
      [present("a1")],
      [{ userId: "u-guest", name: "Guest" }],
      (options.keyless ?? []).map((createdAt) => ({ createdAt })),
      // The account of u-gone no longer exists.
      [
        { id: "u-taker", name: "Taker" },
        { id: "u-guest", name: "Guest" },
      ],
      [member("a1"), member("a2")],
    ]) {
      vi.mocked(db.select).mockReturnValueOnce(chain(rows) as never);
    }
  }

  const revision = {
    inRoom: 2,
    delegated: 0,
    present: 2,
    note: "Inicio",
    entries: [present("a1"), present("a2")],
    guests: [
      { userId: "u-gone", name: "Gone" },
      { userId: "u-guest", name: "Guest" },
    ],
    createdAt: keptAt,
    correctedByUserId: "u-mesa",
    impersonationId: "imp-1",
    byName: "Mesa",
  };
  const admin = { id: "u-admin", name: "Admin" };

  it("names who took and who corrected, the Admin only for whoever may see it", async () => {
    vi.mocked(loadImpersonators).mockResolvedValue(
      new Map([["imp-1", { adminUserId: "u-admin", admin }]]),
    );
    const secretary = { user: { id: "u-sec" }, isAdmin: false } as Actor;
    mockHistory({ untracked: true, revisions: [revision] });
    const history = await loadHeadcountHistory(secretary, { id: "as1" }, "h1");
    expect(loadImpersonators).toHaveBeenCalledWith(["imp-1"]);
    expect(history.untracked).toBe(true);
    expect(history.versions.map((version) => version.byName)).toEqual([
      "Taker",
      "Mesa",
    ]);
    expect(history.versions[1]!.impersonatedBy).toBeNull();
    // A guest whose account is gone reads a null userId, as headcount_guests.
    expect(history.versions[0]!.guests).toEqual(
      expect.arrayContaining([
        { userId: null, name: "Gone" },
        { userId: "u-guest", name: "Guest" },
      ]),
    );
    expect(history.versions[0]!.entries.map((e) => e.member.id)).toEqual(
      expect.arrayContaining(["a1", "a2"]),
    );

    const adminReader = { user: { id: "u-root" }, isAdmin: true } as Actor;
    mockHistory({ revisions: [revision] });
    const forAdmin = await loadHeadcountHistory(
      adminReader,
      { id: "as1" },
      "h1",
    );
    expect(forAdmin.untracked).toBe(false);
    expect(forAdmin.versions[1]!.impersonatedBy).toEqual(admin);
  });

  it("reads a correction the previous release made before any kept version as untracked", async () => {
    vi.mocked(loadImpersonators).mockResolvedValue(new Map());
    // Deploy window: no version kept at all.
    mockHistory({ keyless: [new Date("2026-11-20T10:02:00Z")] });
    expect(
      (await loadHeadcountHistory(actor, { id: "as1" }, "h1")).untracked,
    ).toBe(true);
    // Before the first kept version: what the count was taken as is lost.
    mockHistory({
      revisions: [revision],
      keyless: [new Date("2026-11-20T10:02:00Z")],
    });
    expect(
      (await loadHeadcountHistory(actor, { id: "as1" }, "h1")).untracked,
    ).toBe(true);
    // After it, the count as taken is still the first version.
    mockHistory({
      revisions: [revision],
      keyless: [new Date("2026-11-20T10:07:00Z")],
    });
    expect(
      (await loadHeadcountHistory(actor, { id: "as1" }, "h1")).untracked,
    ).toBe(false);
  });
});

describe("updateHeadcount", () => {
  const takenAt = new Date("2026-11-20T10:00:00Z");
  const stored = {
    id: "h1",
    assemblyId: "as1",
    eligible: 3,
    inRoom: 2,
    delegated: 1,
    present: 3,
    required: 2,
    note: "Inicio",
    takenAt,
    takenByUserId: "u-mesa",
    updatedAt: takenAt,
    correctedAt: null,
    correctedUntracked: false,
  };
  const listed = [
    { memberId: "a1", mark: "present", delegateMemberId: null, voting: true },
    { memberId: "a2", mark: "present", delegateMemberId: null, voting: true },
    { memberId: "a3", mark: "delegated", delegateMemberId: "a1", voting: true },
  ];
  const listedGuests = [
    { userId: "u-guest", name: "Guest" },
    { userId: null, name: "Deleted" },
  ];
  const actor = {
    user: { id: "u-mesa" },
    isAdmin: false,
    impersonation: null,
  } as unknown as Actor;
  const assembly = {
    id: "as1",
    status: "in_session",
    type: "AGO",
  } as AssemblyRow;

  /**
   * A transaction that answers each select by the table it reads and
   * notes every write, in order.
   */
  function recordingTx() {
    const writes: { op: string; table: unknown; values?: unknown }[] = [];
    const reads = new Map<unknown, unknown[]>([
      [headcounts, [stored]],
      [headcountEntries, listed],
      [
        members,
        [asociado("a1", "AAA"), asociado("a2", "BBB"), asociado("a3", "CCC")],
      ],
      [users, [{ userId: "u-guest", name: "Guest" }]],
      [headcountGuests, listedGuests],
    ]);
    const select = () => {
      let rows: unknown[] = [];
      const node: Record<string, unknown> = {
        from: (table: unknown) => {
          rows = reads.get(table) ?? [];
          return node;
        },
        innerJoin: () => node,
        where: () => node,
        then: (resolve: (value: unknown[]) => unknown) => resolve(rows),
      };
      return node;
    };
    const tx = {
      select,
      insert: (table: unknown) => ({
        values: (values: unknown) => {
          writes.push({ op: "insert", table, values });
          const node = {
            returning: async () => [{ id: "rev-1" }],
            then: (resolve: (value: unknown) => unknown) => resolve(undefined),
          };
          return node;
        },
      }),
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => {
          writes.push({ op: "update", table, values });
          return {
            where: () => ({
              returning: async () => [{ ...stored, ...values }],
            }),
          };
        },
      }),
      delete: (table: unknown) => {
        writes.push({ op: "delete", table });
        return { where: async () => undefined };
      },
    };
    return { tx, writes };
  }

  async function correct(body: Parameters<typeof updateHeadcount>[3]) {
    const { tx, writes } = recordingTx();
    vi.mocked(canModerate).mockReturnValue(true);
    vi.mocked(recordEvent).mockClear();
    vi.mocked(db.transaction).mockImplementation((async (
      run: (tx: unknown) => Promise<unknown>,
    ) => run(tx)) as never);
    // What it reads back afterwards (loadHeadcounts): nothing.
    vi.mocked(db.select).mockImplementation(() => chain([]) as never);
    await updateHeadcount(actor, assembly, "h1", body);
    return writes;
  }

  const sameBody = {
    // The stored count, in another order.
    entries: [
      { memberId: "a3", mark: "delegated" as const, delegateId: "a1" },
      { memberId: "a2", mark: "present" as const },
      { memberId: "a1", mark: "present" as const },
    ],
    guests: ["u-guest"],
    note: "Inicio",
    updatedAt: takenAt.toISOString(),
  };

  it("keeps the version a changed delegation replaces, before rewriting it", async () => {
    const writes = await correct({
      ...sameBody,
      entries: [
        { memberId: "a1", mark: "present" },
        { memberId: "a2", mark: "present" },
        { memberId: "a3", mark: "delegated", delegateId: "a2" },
      ],
    });
    const revisionAt = writes.findIndex(
      (write) => write.op === "insert" && write.table === headcountRevisions,
    );
    const entriesDeletedAt = writes.findIndex(
      (write) => write.op === "delete" && write.table === headcountEntries,
    );
    expect(revisionAt).toBeGreaterThanOrEqual(0);
    expect(revisionAt).toBeLessThan(entriesDeletedAt);
    const revision = writes[revisionAt]!.values as Record<string, unknown>;
    expect(revision).toMatchObject({
      assemblyId: "as1",
      headcountId: "h1",
      inRoom: 2,
      delegated: 1,
      present: 3,
      note: "Inicio",
      entries: listed,
      guests: listedGuests,
      correctedByUserId: "u-mesa",
      impersonationId: null,
    });
    const update = writes.find((write) => write.op === "update")!
      .values as Record<string, unknown>;
    expect(update.correctedAt).toBeInstanceOf(Date);
    expect(update.correctedAt).toBe(revision.createdAt);

    const payload = vi.mocked(recordEvent).mock.calls[0]![1].payload!;
    expect(payload.revisionId).toBe("rev-1");
    // Who was there never goes in the event.
    const text = JSON.stringify(payload);
    for (const id of ["a1", "a2", "a3", "u-guest"]) {
      expect(text).not.toContain(id);
    }
  });

  it("keeps no version of a correction that changes nothing", async () => {
    const writes = await correct(sameBody);
    expect(
      writes.some(
        (write) => write.op === "insert" && write.table === headcountRevisions,
      ),
    ).toBe(false);
    const update = writes.find((write) => write.op === "update")!
      .values as Record<string, unknown>;
    expect(update).not.toHaveProperty("correctedAt");
    const call = vi.mocked(recordEvent).mock.calls[0]![1];
    expect(call.type).toBe("headcount_corrected");
    // Null, never left out: a missing key marks a release without versions.
    expect(call.payload).toHaveProperty("revisionId", null);
  });
});
