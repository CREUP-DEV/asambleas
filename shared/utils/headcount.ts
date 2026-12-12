import type { AssemblySettings, MemberKind } from "../constants/domain";

/**
 * Headcounts the Mesa takes during the session (docs/design.md,
 * "Headcounts and quorum"): who is in the room among the members with a
 * vote (the active asociados), who votes through another member's
 * delegation, and which sectorials and guests (accounts with the role
 * Invitado) attend, who never vote nor count for quorum. Pure functions
 * shared by the server, which stores the count, and the Mesa's form, which
 * previews it.
 */

/**
 * The quorum of an assembly type, stored with its calendar rules
 * (`calendar_rules`, edited at /admin/calendario): at least
 * `numerator / denominator` of the members with a vote, or more than that
 * when `strict`. One per type: a session always opens in second call when
 * the type has two, so the first call's quorum is never used.
 */
export interface QuorumThreshold {
  numerator: number;
  denominator: number;
  strict: boolean;
}

/** Members needed for quorum out of `eligible` members with a vote. */
export function quorumRequired(
  eligible: number,
  threshold: QuorumThreshold,
): number {
  const share = eligible * threshold.numerator;
  if (threshold.strict) return Math.floor(share / threshold.denominator) + 1;
  return Math.ceil(share / threshold.denominator);
}

/**
 * The members a headcount lists, in the order the roll is called: the
 * asociados, who vote, then the sectorials, who only attend. The guests
 * (accounts, not members) come last (compareGuests).
 */
export const ROLL_CALL_KINDS = [
  "asociado",
  "sectorial",
] as const satisfies readonly MemberKind[];

/** The members with a vote: the asociados. */
export function votesInHeadcount(kind: MemberKind): boolean {
  return kind === "asociado";
}

interface RollCallMember {
  kind: MemberKind;
  acronym: string;
  name: string;
  university?: string | null;
}

/**
 * How a member is called: its denomination ("Consejo de Estudiantes"), with
 * the university after it when it has one.
 */
function rollCallName(member: RollCallMember): string {
  return member.university
    ? `${member.name} ${member.university}`
    : member.name;
}

function rollCallRank(kind: MemberKind): number {
  const rank = (ROLL_CALL_KINDS as readonly MemberKind[]).indexOf(kind);
  return rank === -1 ? ROLL_CALL_KINDS.length : rank;
}

/**
 * The order of the roll call, the one exception to orderMembers: asociados,
 * then sectorials, each in reverse alphabetical order of its denomination
 * and university, as the Secretaría calls them.
 */
export function compareRollCall(a: RollCallMember, b: RollCallMember): number {
  return (
    rollCallRank(a.kind) - rollCallRank(b.kind) ||
    rollCallName(b).localeCompare(rollCallName(a), "es", {
      sensitivity: "base",
    }) ||
    a.acronym.localeCompare(b.acronym, "es", { sensitivity: "base" })
  );
}

/** Members in the order of the roll call (compareRollCall). */
export function rollCallOrder<T extends RollCallMember>(
  members: readonly T[],
): T[] {
  return [...members].sort(compareRollCall);
}

/**
 * The vote counted on the latest headcount (ARQ-29): with majorities on the
 * members present and no figure typed (null or left out), the count's
 * `present`; a typed figure, zero included, stays. Assent carries no
 * counts, and without a count (none yet, or not loaded) nothing is filled.
 * The one rule of the server (fillPresent in server/utils/domain/
 * headcounts.ts, which adds the CON-3 check) and of the console's preview
 * (sessionFillPresent).
 */
export function withHeadcountPresent<
  V extends { method: string; present?: number | null },
>(
  vote: V,
  headcount: { present: number } | null | undefined,
  settings: Pick<AssemblySettings, "denominator">,
): V {
  if (vote.method === "assent" || !headcount) return vote;
  return settings.denominator === "present" && vote.present == null
    ? { ...vote, present: headcount.present }
    : vote;
}

/** Guests in the roll call, after the members: reverse alphabetical by name. */
export function compareGuests(
  a: { name: string },
  b: { name: string },
): number {
  return b.name.localeCompare(a.name, "es", { sensitivity: "base" });
}

/**
 * How a member takes part in a headcount; absent ones are not listed. Only
 * an asociado delegates.
 */
export const ATTENDANCE_MARKS = ["present", "delegated"] as const;
export type AttendanceMark = (typeof ATTENDANCE_MARKS)[number];

export interface AttendanceEntry {
  memberId: string;
  mark: AttendanceMark;
  /** The member present that votes for this one (only when `delegated`). */
  delegateId?: string | null;
}

/**
 * One member of a version a correction replaced (headcount_revisions):
 * exactly the headcount_entries columns, ids only, read as each member is
 * named now.
 */
export interface HeadcountRevisionEntry {
  memberId: string;
  mark: AttendanceMark;
  delegateMemberId: string | null;
  voting: boolean;
}

/** One guest of a version a correction replaced; null once deleted. */
export interface HeadcountRevisionGuest {
  userId: string | null;
  name: string;
}

/** What two versions of a count are compared on (headcountChanges). */
export interface HeadcountVersionState {
  entries: readonly {
    memberId: string;
    mark: AttendanceMark;
    delegateMemberId: string | null;
  }[];
  guests: readonly HeadcountRevisionGuest[];
  note: string | null;
}

/** How a member took part in one version: null when it was not counted. */
export interface HeadcountMemberState {
  mark: AttendanceMark;
  delegateMemberId: string | null;
}

/** What a correction changed between two versions of a count. */
export interface HeadcountChanges {
  /** The members whose mark or delegate changed, by member id. */
  members: {
    memberId: string;
    from: HeadcountMemberState | null;
    to: HeadcountMemberState | null;
  }[];
  guestsAdded: HeadcountRevisionGuest[];
  guestsRemoved: HeadcountRevisionGuest[];
  note: { from: string | null; to: string | null } | null;
}

/** A guest's key: its account, or its name once the account is deleted. */
function guestKey(guest: HeadcountRevisionGuest): string {
  return guest.userId ?? `name:${guest.name}`;
}

function memberStates(
  entries: HeadcountVersionState["entries"],
): Map<string, HeadcountMemberState> {
  return new Map(
    entries.map((entry) => [
      entry.memberId,
      {
        mark: entry.mark,
        // Only a delegation names a delegate, as the server stores it.
        delegateMemberId:
          entry.mark === "delegated" ? (entry.delegateMemberId ?? null) : null,
      },
    ]),
  );
}

function sameMemberState(
  a: HeadcountMemberState | null,
  b: HeadcountMemberState | null,
): boolean {
  if (!a || !b) return a === b;
  return a.mark === b.mark && a.delegateMemberId === b.delegateMemberId;
}

function byKey<T>(key: (item: T) => string): (a: T, b: T) => number {
  return (a, b) => {
    const first = key(a);
    const second = key(b);
    return first < second ? -1 : first > second ? 1 : 0;
  };
}

/**
 * What changed from one version of a count to the next: the members whose
 * mark or delegate changed (by member id, so the result is stable), the
 * guests marked and unmarked, and the note. The figures follow the entries.
 */
export function headcountChanges(
  before: HeadcountVersionState,
  after: HeadcountVersionState,
): HeadcountChanges {
  const from = memberStates(before.entries);
  const to = memberStates(after.entries);
  const members: HeadcountChanges["members"] = [];
  for (const memberId of new Set([...from.keys(), ...to.keys()])) {
    const was = from.get(memberId) ?? null;
    const is = to.get(memberId) ?? null;
    if (!sameMemberState(was, is))
      members.push({ memberId, from: was, to: is });
  }
  members.sort(byKey((change) => change.memberId));

  const guestsBefore = new Map(
    before.guests.map((guest) => [guestKey(guest), guest]),
  );
  const guestsAfter = new Map(
    after.guests.map((guest) => [guestKey(guest), guest]),
  );
  const guestsAdded = [...guestsAfter]
    .filter(([key]) => !guestsBefore.has(key))
    .map(([, guest]) => ({ userId: guest.userId, name: guest.name }))
    .sort(byKey(guestKey));
  const guestsRemoved = [...guestsBefore]
    .filter(([key]) => !guestsAfter.has(key))
    .map(([, guest]) => ({ userId: guest.userId, name: guest.name }))
    .sort(byKey(guestKey));

  // An empty note is no note, as the form sends it.
  const noteBefore = before.note || null;
  const noteAfter = after.note || null;
  return {
    members,
    guestsAdded,
    guestsRemoved,
    note: noteBefore === noteAfter ? null : { from: noteBefore, to: noteAfter },
  };
}

/** True when a correction changes nothing (headcountChanges is empty). */
export function headcountUnchanged(
  before: HeadcountVersionState,
  after: HeadcountVersionState,
): boolean {
  const changes = headcountChanges(before, after);
  return (
    changes.members.length === 0 &&
    changes.guestsAdded.length === 0 &&
    changes.guestsRemoved.length === 0 &&
    changes.note === null
  );
}

export const HEADCOUNT_PROBLEMS = [
  /** A member is listed twice. */
  "duplicate",
  /** A member is no longer an active asociado nor sectorial. */
  "not_eligible",
  /** A sectorial delegates, though it has no vote. */
  "no_vote",
  /** A delegation names no member with a vote, or the member itself. */
  "delegate_missing",
  /** A member receives more than one delegation. */
  "delegate_twice",
] as const;
export type HeadcountProblem = (typeof HEADCOUNT_PROBLEMS)[number];

export interface HeadcountTally {
  /** Members with a vote in the room. */
  inRoom: number;
  /** Sectorials in the room: they never count. */
  attending: number;
  /** Delegated votes that count: their receiver is in the room. */
  delegated: number;
  /** Members present for quorum and majorities: in the room plus delegated. */
  present: number;
  /**
   * Members whose delegation is kept but does not count, because whoever
   * receives it is not in the room.
   */
  uncounted: Set<string>;
  /** What keeps the count from being stored, by member id. */
  problems: Map<string, HeadcountProblem>;
}

/**
 * Counts a headcount and finds what is wrong with it. A delegated vote
 * counts for quorum and for every vote (RRI art. 19.3, RFAG art. 9.4) only
 * while the member that receives it is in the room; otherwise the
 * delegation is kept (it counts again once that member is back) but adds
 * nothing. Each member receives at most one delegation (Estatutos art.
 * 17.1, RFAG art. 8.5). `eligible` holds the ids of the members with a vote
 * (active asociados); `attendees`, those of the sectorials that may be
 * marked in the room, who add nothing to quorum nor to `present`, never
 * delegate and never receive a delegation.
 */
export function tallyHeadcount(
  entries: readonly AttendanceEntry[],
  eligible: ReadonlySet<string>,
  attendees: ReadonlySet<string> = new Set(),
): HeadcountTally {
  const problems = new Map<string, HeadcountProblem>();
  const seen = new Set<string>();
  const inRoom = new Set<string>();
  let attending = 0;
  for (const entry of entries) {
    if (seen.has(entry.memberId)) {
      problems.set(entry.memberId, "duplicate");
      continue;
    }
    seen.add(entry.memberId);
    if (!eligible.has(entry.memberId)) {
      if (!attendees.has(entry.memberId)) {
        problems.set(entry.memberId, "not_eligible");
      } else if (entry.mark !== "present") {
        problems.set(entry.memberId, "no_vote");
      } else {
        attending += 1;
      }
      continue;
    }
    if (entry.mark === "present") inRoom.add(entry.memberId);
  }

  const received = new Set<string>();
  const uncounted = new Set<string>();
  let delegated = 0;
  for (const entry of entries) {
    if (entry.mark !== "delegated" || problems.has(entry.memberId)) continue;
    if (!eligible.has(entry.memberId)) continue;
    const delegateId = entry.delegateId ?? null;
    if (
      !delegateId ||
      delegateId === entry.memberId ||
      !eligible.has(delegateId)
    ) {
      problems.set(entry.memberId, "delegate_missing");
      continue;
    }
    if (received.has(delegateId)) {
      problems.set(entry.memberId, "delegate_twice");
      continue;
    }
    received.add(delegateId);
    if (inRoom.has(delegateId)) delegated += 1;
    else uncounted.add(entry.memberId);
  }

  return {
    inRoom: inRoom.size,
    attending,
    delegated,
    present: inRoom.size + delegated,
    uncounted,
    problems,
  };
}
