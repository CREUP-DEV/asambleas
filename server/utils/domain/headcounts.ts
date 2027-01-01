import { fail } from "../core/http";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
} from "drizzle-orm";
import { db } from "../../db";
import {
  events,
  headcountEntries,
  headcountGuests,
  headcountRevisions,
  headcounts,
  members,
  roles,
  users,
} from "../../db/schema";
import type {
  AttendanceDto,
  AttendanceGuestDto,
  HeadcountBody,
  HeadcountDto,
  HeadcountGuestDto,
  HeadcountHistoryDto,
  HeadcountMemberDto,
  HeadcountsDto,
  HeadcountUpdateBody,
  HeadcountVersionDto,
  UserRef,
  VoteInput,
} from "~~/shared/types/api";
import type { AssemblySettings } from "~~/shared/constants/domain";
import { quorumRulesOf } from "~~/shared/constants/calendarRules";
import { HEADCOUNT_GUEST_ROLES, SYSTEM_ROLES } from "~~/shared/constants/roles";
import {
  HEADCOUNT_TAKEN_REASON,
  ROLL_CALL_HEADCOUNT_CHANGED_REASON,
  ROLL_CALL_HEADCOUNT_REQUIRED_REASON,
  ROLL_CALL_INCOMPLETE_REASON,
  ROLL_CALL_MISMATCH_REASON,
  VOTE_HEADCOUNT_CHANGED_REASON,
} from "~~/shared/constants/errorReasons";
import {
  ROLL_CALL_KINDS,
  compareGuests,
  compareRollCall,
  headcountUnchanged,
  quorumRequired,
  rollCallOrder,
  tallyHeadcount,
  votesInHeadcount,
  withHeadcountPresent,
  type HeadcountRevisionEntry,
  type HeadcountRevisionGuest,
  type QuorumThreshold,
} from "~~/shared/utils/headcount";
import {
  resolveRollCall,
  rollCallCounts,
  rollCallVoters,
  type RollCallCounts,
  type RollCallVoter,
  type VoteBallot,
  type VoteBallotInput,
} from "~~/shared/utils/rollCall";
import { isStale, STALE_WRITE_DATA } from "../optimisticLock";
import { canManageDocuments, canModerate, type Actor } from "./actor";
import { lockAssembly } from "./agendaWrites";
import type { AssemblyRow } from "./assemblies";
import { loadCalendarRules } from "./calendarRulesStore";
import { diffChanges } from "./changes";
import type { Executor } from "./events";
import { recordEvent } from "./events";
import { correctionWithoutVersions } from "./headcountUntracked";
import { impersonatedByFor, loadImpersonators } from "./impersonators";
import { assertSessionOpen } from "./sessionOpen";

/**
 * Headcounts the Mesa takes during the session (docs/api.md, "Headcounts"):
 * who among the active asociados is in the room or represented by a
 * delegation, and whether that makes quorum under the threshold of the
 * assembly type (`calendar_rules`, the call a session opens in). The
 * sectorials and the guests (accounts with the role Invitado) in the room
 * are written down too, for the record, but never count. Every write locks
 * the assembly row first and records a `headcount` event, so the Mesa's
 * devices refetch. The latest count is the base of majorities on "present"
 * (votesBase).
 */

type HeadcountRow = typeof headcounts.$inferSelect;
type MemberColumns = Pick<
  typeof members.$inferSelect,
  "id" | "acronym" | "name" | "kind" | "university"
>;

const MEMBER_COLUMNS = {
  id: members.id,
  acronym: members.acronym,
  name: members.name,
  kind: members.kind,
  university: members.university,
} as const;

function toHeadcountMember(member: MemberColumns): HeadcountMemberDto {
  return {
    id: member.id,
    acronym: member.acronym,
    name: member.name,
    kind: member.kind,
    university: member.university,
  };
}

/** Counts are taken, and corrected, only while the session is open. */
function assertCountable(assembly: Pick<AssemblyRow, "status">): void {
  assertSessionOpen(assembly.status);
}

/**
 * The members a new count lists, in the order of the roll call: the active
 * asociados (with a vote), then the active sectorials (without).
 */
async function rollCallMembers(executor: Executor): Promise<MemberColumns[]> {
  const rows = await executor
    .select(MEMBER_COLUMNS)
    .from(members)
    .where(
      and(
        inArray(members.kind, [...ROLL_CALL_KINDS]),
        eq(members.active, true),
      ),
    );
  return rollCallOrder(rows);
}

/**
 * The guests a new count lists: the accounts with access and a guest role
 * (HEADCOUNT_GUEST_ROLES: Invitado, given here by hand, and the members of
 * the CAI and the CdG). Reverse alphabetical by name.
 */
async function invitedAccounts(
  executor: Executor,
): Promise<{ userId: string; name: string }[]> {
  const rows = await executor
    .select({ userId: users.id, name: users.name })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .where(
      and(
        inArray(roles.name, [...HEADCOUNT_GUEST_ROLES]),
        isNull(users.accessRevokedAt),
      ),
    );
  return rows.sort(compareGuests);
}

/** The ids a count may list: who votes and who only attends. */
interface RollCallSets {
  voters: Set<string>;
  attendees: Set<string>;
}

function rollCallSets(listed: readonly MemberColumns[]): RollCallSets {
  const sets: RollCallSets = { voters: new Set(), attendees: new Set() };
  for (const member of listed) {
    if (votesInHeadcount(member.kind)) sets.voters.add(member.id);
    else sets.attendees.add(member.id);
  }
  return sets;
}

async function quorumOf(
  assembly: Pick<AssemblyRow, "type">,
  executor: Executor,
): Promise<QuorumThreshold> {
  return quorumRulesOf(
    assembly.type,
    await loadCalendarRules(executor, assembly.type),
  );
}

interface StoredEntry {
  memberId: string;
  mark: HeadcountDto["entries"][number]["mark"];
  delegateMemberId: string | null;
  voting: boolean;
}

function toHeadcountDto(
  row: HeadcountRow,
  entries: StoredEntry[],
  guests: HeadcountGuestDto[],
  refs: Map<string, HeadcountMemberDto>,
): HeadcountDto {
  return {
    id: row.id,
    eligible: row.eligible,
    inRoom: row.inRoom,
    delegated: row.delegated,
    present: row.present,
    attending: entries.filter((entry) => !entry.voting).length + guests.length,
    required: row.required,
    quorum: row.present >= row.required,
    note: row.note,
    takenAt: row.takenAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    correctedAt: row.correctedAt?.toISOString() ?? null,
    entries: toEntryDtos(entries, refs),
    guests: [...guests].sort(compareGuests),
  };
}

/** Entries as a count lists them; a member no longer found is skipped. */
function toEntryDtos(
  entries: readonly StoredEntry[],
  refs: Map<string, HeadcountMemberDto>,
): HeadcountDto["entries"] {
  return entries.flatMap((entry) => {
    const member = refs.get(entry.memberId);
    if (!member) return [];
    return [
      {
        member,
        mark: entry.mark,
        delegate: entry.delegateMemberId
          ? (refs.get(entry.delegateMemberId) ?? null)
          : null,
        voting: entry.voting,
      },
    ];
  });
}

/**
 * The order of a count's entries: those it counted with a vote first (a
 * member that changed kind since stays where the count had it), then the
 * roll-call order.
 */
function entryOrder(
  refs: Map<string, HeadcountMemberDto>,
): (a: StoredEntry, b: StoredEntry) => number {
  return (a, b) => {
    if (a.voting !== b.voting) return a.voting ? -1 : 1;
    const first = refs.get(a.memberId);
    const second = refs.get(b.memberId);
    return first && second ? compareRollCall(first, second) : 0;
  };
}

function groupBy<T extends { headcountId: string }>(
  rows: T[],
): Map<string, T[]> {
  const byHeadcount = new Map<string, T[]>();
  for (const row of rows) {
    const list = byHeadcount.get(row.headcountId) ?? [];
    list.push(row);
    byHeadcount.set(row.headcountId, list);
  }
  return byHeadcount;
}

/**
 * GET .../headcounts: every count of the assembly, newest first, with the
 * quorum threshold of its type and, for the Mesa (canModerate), the members
 * and guests a new count lists (roll-call order; empty for anyone else, since
 * the guests are people). Entries follow the roll-call order too. Public to
 * everyone who sees the assembly, for transparency: who was in the room, the
 * delegations and the quorum are shown in the live view and on the
 * projection. Who was counted goes to everyone but the Mesa for the latest
 * count only (headcountsForReader). `live` (`?for=live`, the live view)
 * answers the Mesa as the room too (readsWholeHeadcounts): that page shows
 * the latest count and the earlier ones' figures, never the roll call.
 */
export async function loadHeadcounts(
  actor: Actor,
  assembly: AssemblyRow,
  options: { live?: boolean } = {},
): Promise<HeadcountsDto> {
  const rows = await db
    .select()
    .from(headcounts)
    .where(eq(headcounts.assemblyId, assembly.id))
    .orderBy(desc(headcounts.takenAt), desc(headcounts.id));
  const ids = rows.map((row) => row.id);
  const [entries, guestRows] =
    ids.length > 0
      ? await Promise.all([
          db
            .select()
            .from(headcountEntries)
            .where(inArray(headcountEntries.headcountId, ids)),
          db
            .select()
            .from(headcountGuests)
            .where(inArray(headcountGuests.headcountId, ids)),
        ])
      : [[], []];
  const mesa = readsWholeHeadcounts(actor, options.live ?? false);
  // Everyone else reads who was counted in the latest count only
  // (headcountsForReader): only its members are named.
  const named = mesa
    ? entries
    : entries.filter((entry) => entry.headcountId === ids[0]);
  const memberIds = [
    ...new Set(
      named.flatMap((entry) =>
        entry.delegateMemberId
          ? [entry.memberId, entry.delegateMemberId]
          : [entry.memberId],
      ),
    ),
  ];
  // The roll call is what a new count lists, the Mesa's; the members an
  // entry names are all in `counted`.
  const [counted, listed, invited, quorum] = await Promise.all([
    memberIds.length > 0
      ? db
          .select(MEMBER_COLUMNS)
          .from(members)
          .where(inArray(members.id, memberIds))
      : Promise.resolve([] as MemberColumns[]),
    mesa ? rollCallMembers(db) : Promise.resolve([] as MemberColumns[]),
    mesa ? invitedAccounts(db) : Promise.resolve([]),
    quorumOf(assembly, db),
  ]);
  const refs = new Map<string, HeadcountMemberDto>(
    [...counted, ...listed].map((member) => [
      member.id,
      toHeadcountMember(member),
    ]),
  );
  const entriesBy = groupBy(entries);
  const guestsBy = groupBy(guestRows);
  const order = entryOrder(refs);
  const dtos = rows.map((row) =>
    toHeadcountDto(
      row,
      (entriesBy.get(row.id) ?? []).sort(order),
      (guestsBy.get(row.id) ?? []).map(({ userId, name }) => ({
        userId,
        name,
      })),
      refs,
    ),
  );
  return {
    ...headcountsForReader(dtos, mesa),
    members: mesa ? listed.map(toHeadcountMember) : [],
    guests: invited,
    quorum,
  };
}

/**
 * Whether a read of the headcounts gets them whole, with the roll call and
 * the invited accounts a new count lists: only the Mesa, which takes and
 * corrects them, and never for the live view (`live`), which reads what the
 * room reads whoever asks (HOJ-8).
 */
export function readsWholeHeadcounts(actor: Actor, live: boolean): boolean {
  return !live && canModerate(actor);
}

/**
 * The counts (newest first) as a reader gets them: the Mesa, which
 * corrects any of them, every one whole; everyone else the latest whole in
 * `latest` and the list as figures only (no entries nor guests, which the
 * room reads of the latest alone), so a phone neither downloads who was
 * counted in earlier counts nor the latest twice.
 */
export function headcountsForReader(
  dtos: HeadcountDto[],
  mesa: boolean,
): Pick<HeadcountsDto, "headcounts" | "latest"> {
  const latest = dtos[0] ?? null;
  if (mesa) return { headcounts: dtos, latest };
  return {
    headcounts: dtos.map((dto) => ({ ...dto, entries: [], guests: [] })),
    latest,
  };
}

/**
 * Validates the marks against who may vote and who may only attend, and
 * counts them. 422 `{ problems: [{ memberId, problem }] }` when the form is
 * wrong.
 */
function tallyOrFail(body: HeadcountBody, sets: RollCallSets) {
  const tally = tallyHeadcount(body.entries, sets.voters, sets.attendees);
  if (tally.problems.size > 0) {
    fail(422, "El recuento no es válido", {
      problems: [...tally.problems].map(([memberId, problem]) => ({
        memberId,
        problem,
      })),
    });
  }
  return tally;
}

/**
 * The guests of the body, each with its name: every one must be listed in
 * `allowed` (by account id) and listed once. 422 `{ guests: [ids] }`
 * otherwise.
 */
function guestsOrFail(
  body: HeadcountBody,
  allowed: ReadonlyMap<string, string>,
): { userId: string; name: string }[] {
  const ids = body.guests ?? [];
  const seen = new Set<string>();
  const wrong = new Set<string>();
  for (const id of ids) {
    if (seen.has(id) || !allowed.has(id)) wrong.add(id);
    seen.add(id);
  }
  if (wrong.size > 0) {
    fail(422, "Algún invitado indicado no es válido", {
      guests: [...wrong],
    });
  }
  return ids.map((userId) => ({ userId, name: allowed.get(userId)! }));
}

async function writeEntries(
  tx: Executor,
  headcountId: string,
  body: HeadcountBody,
  voters: ReadonlySet<string>,
  guests: readonly { userId: string; name: string }[],
): Promise<void> {
  if (body.entries.length > 0) {
    await tx.insert(headcountEntries).values(
      body.entries.map((entry) => ({
        headcountId,
        memberId: entry.memberId,
        mark: entry.mark,
        delegateMemberId:
          entry.mark === "delegated" ? (entry.delegateId ?? null) : null,
        voting: voters.has(entry.memberId),
      })),
    );
  }
  if (guests.length > 0) {
    await tx
      .insert(headcountGuests)
      .values(guests.map((guest) => ({ headcountId, ...guest })));
  }
}

/** What an event says about a count: figures only, never who was there. */
function countPayload(row: Pick<HeadcountRow, keyof CountFigures>) {
  return {
    eligible: row.eligible,
    present: row.present,
    required: row.required,
    quorum: row.present >= row.required,
  };
}

type CountFigures = Pick<HeadcountRow, "eligible" | "present" | "required">;

/**
 * Taking or correcting a headcount is the Mesa's (session:moderate). The
 * routes check it first too; this keeps the rule with the function for any
 * other caller.
 */
function requireHeadcountTaker(actor: Actor): void {
  if (!canModerate(actor)) fail(403, "No puedes tomar recuentos");
}

/**
 * POST .../headcounts (session:moderate): stores a new count of the active
 * asociados, with the sectorials and guests in the room, checked against
 * the quorum threshold of the type in force. Refused in a draft or closed
 * assembly. With `expectedLatestId` (the latest count when the form opened,
 * null for none: CON-8), 409 `headcount_taken` and nothing stored when
 * another count was saved since, read under the assembly's lock; left out
 * (a page of an earlier release), nothing is checked.
 */
export async function recordHeadcount(
  actor: Actor,
  assembly: AssemblyRow,
  body: HeadcountBody,
): Promise<HeadcountsDto> {
  requireHeadcountTaker(actor);
  assertCountable(assembly);
  await db.transaction(async (tx) => {
    const locked = await lockAssembly(tx, assembly.id);
    assertCountable(locked);
    if (body.expectedLatestId !== undefined) {
      const latest = await latestHeadcount(tx, assembly.id);
      if (!headcountSeenHolds(body.expectedLatestId, latest)) {
        fail(409, "Se ha guardado otro recuento mientras tanto", {
          reason: HEADCOUNT_TAKEN_REASON,
        });
      }
    }
    const quorum = await quorumOf(locked, tx);
    const sets = rollCallSets(await rollCallMembers(tx));
    const tally = tallyOrFail(body, sets);
    const guests = guestsOrFail(
      body,
      new Map(
        (await invitedAccounts(tx)).map((guest) => [guest.userId, guest.name]),
      ),
    );
    const required = quorumRequired(sets.voters.size, quorum);
    const [created] = await tx
      .insert(headcounts)
      .values({
        assemblyId: assembly.id,
        eligible: sets.voters.size,
        inRoom: tally.inRoom,
        delegated: tally.delegated,
        present: tally.present,
        required,
        note: body.note ?? null,
        takenByUserId: actor.user.id,
      })
      .returning();
    await writeEntries(tx, created!.id, body, sets.voters, guests);
    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "headcount",
      entityId: created!.id,
      type: "headcount_recorded",
      payload: countPayload(created!),
      actor,
    });
  });
  return loadHeadcounts(actor, assembly);
}

/**
 * PUT .../headcounts/[headcount] (session:moderate): corrects a count. The
 * members it may list are those a new count lists plus those it already
 * listed, each as the count had it: a member it counted with a vote keeps
 * it, and one it listed without a vote never gets one, so a correction never
 * turns a sectorial into a vote. The guests are the accounts with the role
 * Invitado now plus those it already listed. Its `eligible` and `required`
 * stay those of the moment it was taken. Optimistic lock on `updatedAt`
 * (409 when stale). When it changes anything (who, delegations, guests or
 * note) it keeps the version it replaces in headcount_revisions, with who
 * corrected it, and stamps `correctedAt`; one that changes nothing keeps no
 * version and leaves `correctedAt` alone, though its event is recorded
 * (with a null `revisionId`).
 */
export async function updateHeadcount(
  actor: Actor,
  assembly: AssemblyRow,
  headcountId: string,
  body: HeadcountUpdateBody,
): Promise<HeadcountsDto> {
  requireHeadcountTaker(actor);
  assertCountable(assembly);
  await db.transaction(async (tx) => {
    const locked = await lockAssembly(tx, assembly.id);
    assertCountable(locked);
    // The correction's moment: when the replaced version ends and the new
    // one starts, so the windows of the versions agree.
    const at = new Date();
    const [row] = await tx
      .select()
      .from(headcounts)
      .where(
        and(
          eq(headcounts.id, headcountId),
          eq(headcounts.assemblyId, assembly.id),
        ),
      );
    if (!row) fail(404, "Recuento no encontrado");
    if (isStale(row.updatedAt, body.updatedAt)) {
      fail(409, "El recuento ha cambiado. Recarga la página", STALE_WRITE_DATA);
    }

    const listed: StoredEntry[] = await tx
      .select({
        memberId: headcountEntries.memberId,
        mark: headcountEntries.mark,
        delegateMemberId: headcountEntries.delegateMemberId,
        voting: headcountEntries.voting,
      })
      .from(headcountEntries)
      .where(eq(headcountEntries.headcountId, row.id));
    const sets = rollCallSets(await rollCallMembers(tx));
    for (const entry of listed) {
      // As the count had it: neither a vote won nor a vote lost since.
      sets.voters.delete(entry.memberId);
      sets.attendees.delete(entry.memberId);
      if (entry.voting) sets.voters.add(entry.memberId);
      else sets.attendees.add(entry.memberId);
    }
    const tally = tallyOrFail(body, sets);

    // The guests it listed keep the name they had then.
    const allowed = new Map(
      (await invitedAccounts(tx)).map((guest) => [guest.userId, guest.name]),
    );
    const listedGuests = await tx
      .select({ userId: headcountGuests.userId, name: headcountGuests.name })
      .from(headcountGuests)
      .where(eq(headcountGuests.headcountId, row.id));
    for (const guest of listedGuests) {
      if (guest.userId) allowed.set(guest.userId, guest.name);
    }
    const guests = guestsOrFail(body, allowed);

    const next = {
      inRoom: tally.inRoom,
      delegated: tally.delegated,
      present: tally.present,
      note: body.note ?? null,
    };
    // The version this correction replaces is kept when anything changes
    // (who, delegations, guests or note; the figures follow the entries),
    // before the rows are rewritten. Who was there never goes in the event.
    const snapshot = headcountSnapshot(row, listed, listedGuests);
    const changed = !headcountUnchanged(snapshot, {
      entries: body.entries.map((entry) => ({
        memberId: entry.memberId,
        mark: entry.mark,
        delegateMemberId:
          entry.mark === "delegated" ? (entry.delegateId ?? null) : null,
      })),
      // A deleted account's guest stays, as the rewrite below keeps it.
      guests: [
        ...guests,
        ...listedGuests.filter((guest) => guest.userId === null),
      ],
      note: next.note,
    });
    const [revision] = changed
      ? await tx
          .insert(headcountRevisions)
          .values({
            assemblyId: assembly.id,
            headcountId: row.id,
            ...snapshot,
            correctedByUserId: actor.user.id,
            impersonationId: actor.impersonation?.id ?? null,
            createdAt: at,
          })
          .returning({ id: headcountRevisions.id })
      : [];
    const [updated] = await tx
      .update(headcounts)
      .set(changed ? { ...next, correctedAt: at } : next)
      .where(eq(headcounts.id, row.id))
      .returning();
    await tx
      .delete(headcountEntries)
      .where(eq(headcountEntries.headcountId, row.id));
    // A deleted account's entry stays: it was there, and no form lists it.
    await tx
      .delete(headcountGuests)
      .where(
        and(
          eq(headcountGuests.headcountId, row.id),
          isNotNull(headcountGuests.userId),
        ),
      );
    await writeEntries(tx, row.id, body, sets.voters, guests);
    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "headcount",
      entityId: row.id,
      type: "headcount_corrected",
      payload: {
        ...countPayload(updated!),
        // The note is the Mesa's label for the count, not a correction note.
        changes: diffChanges(row, next, {
          keys: ["inRoom", "delegated", "present", "note"],
        }),
        // Only the Admin log shows it (not in EVENT_PAYLOAD_KEYS); who was
        // there is read in the revision, through the count's history. Null
        // when nothing changed, never left out: an event without the key was
        // recorded by a release that kept no versions (loadHeadcountHistory).
        revisionId: revision?.id ?? null,
      },
      actor,
    });
  });
  return loadHeadcounts(actor, assembly);
}

/** A version of a count as headcount_revisions keeps it. */
export interface HeadcountSnapshot {
  inRoom: number;
  delegated: number;
  present: number;
  note: string | null;
  entries: HeadcountRevisionEntry[];
  guests: HeadcountRevisionGuest[];
}

/**
 * The version of a count a correction is about to replace: its figures and
 * note, every entry (mark, delegate, vote) and every guest, a deleted
 * account's (null userId) included.
 */
export function headcountSnapshot(
  row: Pick<HeadcountRow, "inRoom" | "delegated" | "present" | "note">,
  listed: readonly StoredEntry[],
  listedGuests: readonly HeadcountRevisionGuest[],
): HeadcountSnapshot {
  return {
    inRoom: row.inRoom,
    delegated: row.delegated,
    present: row.present,
    note: row.note,
    entries: listed.map(({ memberId, mark, delegateMemberId, voting }) => ({
      memberId,
      mark,
      delegateMemberId,
      voting,
    })),
    guests: listedGuests.map(({ userId, name }) => ({ userId, name })),
  };
}

/** A replaced version as the history reads it: who replaced it, and when. */
export interface HeadcountRevisionRead extends HeadcountSnapshot {
  createdAt: Date;
  byName: string | null;
  impersonatedBy: UserRef | null;
}

/**
 * The versions of a count, oldest first: each revision (the version a
 * correction replaced), then the count as it is now. A version starts when
 * the count was taken (by whoever took it) or when the correction before it
 * replaced the previous one (by whoever corrected it), and lasts until the
 * next correction (null for the one in force). Entries follow entryOrder
 * and guests the roll call; a member no longer found is skipped.
 */
export function headcountVersions(
  row: Pick<HeadcountRow, "takenAt" | "required">,
  takenByName: string | null,
  revisions: readonly HeadcountRevisionRead[],
  current: HeadcountSnapshot,
  refs: Map<string, HeadcountMemberDto>,
): HeadcountVersionDto[] {
  const states = [...revisions, current];
  const order = entryOrder(refs);
  return states.map((state, index) => {
    const previous = index > 0 ? revisions[index - 1]! : null;
    const next = revisions[index];
    return {
      from: (previous?.createdAt ?? row.takenAt).toISOString(),
      until: next ? next.createdAt.toISOString() : null,
      byName: previous ? previous.byName : takenByName,
      impersonatedBy: previous?.impersonatedBy ?? null,
      inRoom: state.inRoom,
      delegated: state.delegated,
      present: state.present,
      quorum: state.present >= row.required,
      note: state.note,
      entries: toEntryDtos([...state.entries].sort(order), refs),
      guests: state.guests
        .map(({ userId, name }) => ({ userId, name }))
        .sort(compareGuests),
    };
  });
}

/** How an account is named in a history: never an email. */
const userName = sql<string>`coalesce(${users.externalName}, ${users.name})`;

/**
 * GET .../headcounts/[headcount]/history: every version of a count, from
 * the one taken to the one in force, with who corrected each and when (the
 * Admin behind an impersonation, as impersonatedByFor lets the reader see
 * it). Who was there in earlier versions is read here, so only the readers
 * of «Asistencia» (requireAttendanceReader). `untracked`: corrected before
 * the platform kept the versions, so the first version is not the one
 * taken: before migration 0069 (`corrected_untracked`), or by the previous
 * release while a deploy applies it or after a rollback, which records its
 * `headcount_corrected` event without the `revisionId` key
 * (correctionWithoutVersions), before the count's first kept version. The
 * boots of the releases up to 8a95a53 gave such a count without kept
 * versions `corrected_untracked` and its `corrected_at`; for a count with
 * kept versions the event covers it for good. One such correction after a
 * kept version still reads as part of the next kept one (an open gap: rare,
 * and no screen says so yet).
 */
export async function loadHeadcountHistory(
  actor: Actor,
  assembly: Pick<AssemblyRow, "id">,
  headcountId: string,
): Promise<HeadcountHistoryDto> {
  requireAttendanceReader(actor);
  const [row] = await db
    .select()
    .from(headcounts)
    .where(
      and(
        eq(headcounts.id, headcountId),
        eq(headcounts.assemblyId, assembly.id),
      ),
    );
  if (!row) fail(404, "Recuento no encontrado");

  const [revisionRows, entries, guestRows, [firstUntracked]] =
    await Promise.all([
      db
        .select({
          inRoom: headcountRevisions.inRoom,
          delegated: headcountRevisions.delegated,
          present: headcountRevisions.present,
          note: headcountRevisions.note,
          entries: headcountRevisions.entries,
          guests: headcountRevisions.guests,
          createdAt: headcountRevisions.createdAt,
          correctedByUserId: headcountRevisions.correctedByUserId,
          impersonationId: headcountRevisions.impersonationId,
          byName: userName,
        })
        .from(headcountRevisions)
        .leftJoin(users, eq(users.id, headcountRevisions.correctedByUserId))
        .where(eq(headcountRevisions.headcountId, row.id))
        .orderBy(asc(headcountRevisions.createdAt), asc(headcountRevisions.id)),
      db
        .select({
          memberId: headcountEntries.memberId,
          mark: headcountEntries.mark,
          delegateMemberId: headcountEntries.delegateMemberId,
          voting: headcountEntries.voting,
        })
        .from(headcountEntries)
        .where(eq(headcountEntries.headcountId, row.id)),
      db
        .select({ userId: headcountGuests.userId, name: headcountGuests.name })
        .from(headcountGuests)
        .where(eq(headcountGuests.headcountId, row.id)),
      // The first correction a release without versions made: its event has
      // no `revisionId` key (this release writes null when nothing changed).
      db
        .select({ createdAt: events.createdAt })
        .from(events)
        .where(
          and(
            eq(events.entityType, "headcount"),
            eq(events.entityId, row.id),
            eq(events.type, "headcount_corrected"),
            correctionWithoutVersions,
          ),
        )
        .orderBy(asc(events.createdAt))
        .limit(1),
    ]);
  const firstKept = revisionRows[0]?.createdAt ?? null;
  const untracked =
    row.correctedUntracked ||
    (firstUntracked !== undefined &&
      (firstKept === null || firstUntracked.createdAt < firstKept));

  // A revision keeps the account ids it had: one deleted since reads null,
  // as headcount_guests does. The account that took the count is named too.
  const accountIds = [
    ...new Set(
      [
        row.takenByUserId,
        ...revisionRows.flatMap((revision) =>
          revision.guests.map((guest) => guest.userId),
        ),
      ].filter((id): id is string => id !== null),
    ),
  ];
  const memberIds = [
    ...new Set(
      [
        ...revisionRows.flatMap((revision) => revision.entries),
        ...entries,
      ].flatMap((entry) =>
        entry.delegateMemberId
          ? [entry.memberId, entry.delegateMemberId]
          : [entry.memberId],
      ),
    ),
  ];
  const [accounts, counted, impersonators] = await Promise.all([
    accountIds.length > 0
      ? db
          .select({ id: users.id, name: userName })
          .from(users)
          .where(inArray(users.id, accountIds))
      : Promise.resolve([] as { id: string; name: string }[]),
    memberIds.length > 0
      ? db
          .select(MEMBER_COLUMNS)
          .from(members)
          .where(inArray(members.id, memberIds))
      : Promise.resolve([] as MemberColumns[]),
    loadImpersonators(revisionRows.map((revision) => revision.impersonationId)),
  ]);
  const names = new Map(accounts.map((account) => [account.id, account.name]));
  const refs = new Map<string, HeadcountMemberDto>(
    counted.map((member) => [member.id, toHeadcountMember(member)]),
  );
  const revisions = revisionRows.map((revision): HeadcountRevisionRead => ({
    inRoom: revision.inRoom,
    delegated: revision.delegated,
    present: revision.present,
    note: revision.note,
    entries: revision.entries,
    guests: revision.guests.map((guest) => ({
      userId: guest.userId && names.has(guest.userId) ? guest.userId : null,
      name: guest.name,
    })),
    createdAt: revision.createdAt,
    byName: revision.byName ?? null,
    impersonatedBy: impersonatedByFor(
      actor,
      {
        actorUserId: revision.correctedByUserId,
        impersonationId: revision.impersonationId,
      },
      impersonators,
    ),
  }));
  return {
    eligible: row.eligible,
    required: row.required,
    untracked,
    versions: headcountVersions(
      row,
      row.takenByUserId ? (names.get(row.takenByUserId) ?? null) : null,
      revisions,
      headcountSnapshot(row, entries, guestRows),
      refs,
    ),
  };
}

/**
 * The members a set of headcount entries counted: each one once, whether in
 * the room or delegated (a delegated member attends through its delegate),
 * and the delegates too.
 */
export function attendedMemberIds(
  entries: readonly Pick<StoredEntry, "memberId" | "delegateMemberId">[],
): string[] {
  const ids = new Set<string>();
  for (const entry of entries) {
    ids.add(entry.memberId);
    if (entry.delegateMemberId) ids.add(entry.delegateMemberId);
  }
  return [...ids];
}

/** Who may read who attended: the Secretaría and the Mesa. */
export function requireAttendanceReader(actor: Actor): void {
  if (!canManageDocuments(actor) && !canModerate(actor)) {
    fail(403, "No tienes permiso para ver la asistencia");
  }
}

/** The guest role an account holds now, as AttendanceGuestDto names it. */
function guestRole(roleName: string | null): AttendanceGuestDto["role"] {
  if (roleName === SYSTEM_ROLES.CAI) return "cai";
  if (roleName === SYSTEM_ROLES.CDG) return "cdg";
  return "invitado";
}

/**
 * The guests a set of counts marked, each once (by account, or by name once
 * the account is deleted), named as the first row of it reads: pass them
 * newest count first, with the account's Intranet initials and university.
 * Reverse alphabetical, as the roll call lists them.
 */
export function attendedGuests(
  rows: readonly {
    userId: string | null;
    name: string;
    roleName: string | null;
    initials: string | null;
    university: string | null;
  }[],
): AttendanceGuestDto[] {
  const byKey = new Map<string, AttendanceGuestDto>();
  for (const row of rows) {
    const key = row.userId ?? `name:${row.name}`;
    if (byKey.has(key)) continue;
    byKey.set(key, {
      userId: row.userId,
      name: row.name,
      role: guestRole(row.roleName),
      acronym: row.initials?.trim() || null,
      university: row.university?.trim() || null,
    });
  }
  return [...byKey.values()].sort(compareGuests);
}

/**
 * GET .../attendance: every member any headcount of the assembly counted,
 * in the room or through a delegation, as each is named now, in the order of
 * the roll call, and every guest any of them marked in the room. Earlier
 * counts' entries are read here, so only the readers of
 * requireAttendanceReader (the Mesa reads them already).
 */
export async function loadAttendance(
  assembly: Pick<AssemblyRow, "id">,
): Promise<AttendanceDto> {
  const rows = await db
    .select({
      headcountId: headcounts.id,
      memberId: headcountEntries.memberId,
      delegateMemberId: headcountEntries.delegateMemberId,
    })
    .from(headcounts)
    .leftJoin(headcountEntries, eq(headcountEntries.headcountId, headcounts.id))
    .where(eq(headcounts.assemblyId, assembly.id));
  const taken = new Set(rows.map((row) => row.headcountId)).size;
  const ids = attendedMemberIds(
    rows.flatMap((row) =>
      row.memberId
        ? [{ memberId: row.memberId, delegateMemberId: row.delegateMemberId }]
        : [],
    ),
  );
  const attendees =
    ids.length > 0
      ? await db
          .select(MEMBER_COLUMNS)
          .from(members)
          .where(inArray(members.id, ids))
      : [];
  const guestRows = await db
    .select({
      userId: headcountGuests.userId,
      name: headcountGuests.name,
      roleName: roles.name,
      initials: users.externalInitials,
      university: users.university,
    })
    .from(headcountGuests)
    .innerJoin(headcounts, eq(headcounts.id, headcountGuests.headcountId))
    .leftJoin(users, eq(users.id, headcountGuests.userId))
    .leftJoin(roles, eq(roles.id, users.roleId))
    .where(eq(headcounts.assemblyId, assembly.id))
    .orderBy(desc(headcounts.takenAt), desc(headcounts.id));
  return {
    headcounts: taken,
    attendees: rollCallOrder(attendees).map(toHeadcountMember),
    guests: attendedGuests(guestRows),
  };
}

/** The count in force: the latest one taken in the assembly. */
export async function latestHeadcount(
  executor: Executor,
  assemblyId: string,
): Promise<Pick<HeadcountRow, "id" | "present"> | null> {
  const [row] = await executor
    .select({ id: headcounts.id, present: headcounts.present })
    .from(headcounts)
    .where(eq(headcounts.assemblyId, assemblyId))
    .orderBy(desc(headcounts.takenAt), desc(headcounts.id))
    .limit(1);
  return row ?? null;
}

/**
 * The base of a vote: with majorities on the members present and no figure
 * typed for this vote, the latest headcount's; the vote records which count
 * was in force either way. Assent carries no counts. A vote reads it with
 * the transaction that records it, under the assembly's share lock taken
 * first (shareLockAssembly): a headcount being saved commits before, or
 * waits until the vote commits.
 */
export async function withHeadcount(
  executor: Executor,
  assemblyId: string,
  vote: VoteInput,
  settings: Pick<AssemblySettings, "denominator">,
): Promise<{
  vote: VoteInput;
  headcountId: string | null;
  /** A registered vote's ballots, as recorded. */
  ballots?: VoteBallot[];
}> {
  if (vote.method === "assent") return { vote, headcountId: null };
  // Never on typed counts: without ballots it is refused as incomplete.
  if (vote.method === "roll_call") {
    const resolved = await resolveRollCallBallots(
      executor,
      assemblyId,
      vote.ballots ?? [],
      0,
      vote.rollCallHeadcountId,
    );
    return {
      vote: withRollCallCounts(vote, resolved.counts),
      headcountId: resolved.headcountId,
      ballots: resolved.ballots,
    };
  }
  const latest = await latestHeadcount(executor, assemblyId);
  return fillPresent(vote, latest, settings);
}

/** The vote with the counts its ballots give, whatever was typed. */
export function withRollCallCounts(
  vote: VoteInput,
  counts: RollCallCounts,
): VoteInput {
  return {
    ...vote,
    inFavor: counts.inFavor,
    against: counts.against,
    abstentions: counts.abstentions,
    blank: 0,
    invalid: 0,
    notCast: counts.notCast,
    present: counts.present,
  };
}

/**
 * The voters of a headcount (rollCallVoters), in the roll call's order, read
 * with the transaction that records the vote.
 */
export async function loadRollCallVoters(
  executor: Executor,
  headcountId: string,
): Promise<RollCallVoter[]> {
  const entries = await executor
    .select({
      member: MEMBER_COLUMNS,
      mark: headcountEntries.mark,
      voting: headcountEntries.voting,
      delegateMemberId: headcountEntries.delegateMemberId,
    })
    .from(headcountEntries)
    .innerJoin(members, eq(members.id, headcountEntries.memberId))
    .where(eq(headcountEntries.headcountId, headcountId));
  const delegateIds = entries
    .map((entry) => entry.delegateMemberId)
    .filter((id): id is string => id !== null);
  const delegates = new Map(
    (delegateIds.length > 0
      ? await executor
          .select({ id: members.id, acronym: members.acronym })
          .from(members)
          .where(inArray(members.id, delegateIds))
      : []
    ).map((row) => [row.id, row]),
  );
  return rollCallVoters(
    [...entries]
      .sort((a, b) => compareRollCall(a.member, b.member))
      .map((entry) => ({
        member: entry.member,
        mark: entry.mark,
        voting: entry.voting,
        delegate: entry.delegateMemberId
          ? (delegates.get(entry.delegateMemberId) ?? null)
          : null,
      })),
  );
}

/**
 * The ballots of a registered vote checked against the latest headcount
 * (user's decision of 2026-11-21): its voters (loadRollCallVoters) in the
 * roll call's order, each with the ballot sent. 409 without a headcount to
 * call, or when its voters are not as many as its `present`; 422 for a voter
 * left out, a ballot of someone who is not a voter, a repeated one, or a
 * choice the vote does not take (`optionCount` for a vote between
 * alternatives).
 */
export async function resolveRollCallBallots(
  executor: Executor,
  assemblyId: string,
  ballots: readonly VoteBallotInput[],
  optionCount = 0,
  calledFrom?: string,
): Promise<{
  ballots: VoteBallot[];
  counts: RollCallCounts;
  headcountId: string;
}> {
  const latest = await latestHeadcount(executor, assemblyId);
  if (!latest) {
    fail(
      409,
      "Para registrar el voto de cada delegación hace falta un recuento de presentes",
      { reason: ROLL_CALL_HEADCOUNT_REQUIRED_REASON },
    );
  }
  // A headcount taken while the roll was called changes who votes: the
  // Mesa calls the new one: the form keeps its rows and offers «Pasar lista
  // con el nuevo».
  if (calledFrom && calledFrom !== latest.id) {
    fail(
      409,
      "El recuento de presentes ha cambiado: vuelve a pasar lista con el nuevo",
      { reason: ROLL_CALL_HEADCOUNT_CHANGED_REASON },
    );
  }
  const voters = await loadRollCallVoters(executor, latest.id);
  // `present` is the base of the majorities: the roll never changes it.
  if (voters.length === 0 || voters.length !== latest.present) {
    fail(
      409,
      "El último recuento de presentes no cuadra con las delegaciones con voto: guarda uno nuevo y vuelve a pasar lista",
      { reason: ROLL_CALL_HEADCOUNT_REQUIRED_REASON },
    );
  }
  const result = resolveRollCall(voters, ballots, optionCount);
  if ("problem" in result) {
    if (result.problem.reason === "missing_ballots") {
      fail(422, "Falta el voto de alguna delegación presente", {
        reason: ROLL_CALL_INCOMPLETE_REASON,
        members: result.problem.memberIds,
      });
    }
    fail(
      422,
      result.problem.reason === "unknown_member"
        ? "Alguna delegación no está en el último recuento de presentes"
        : result.problem.reason === "repeated_member"
          ? "Alguna delegación vota dos veces"
          : "Algún voto no corresponde a esta votación",
      { reason: ROLL_CALL_MISMATCH_REASON },
    );
  }
  return {
    ballots: result.ballots,
    counts: rollCallCounts(result.ballots, optionCount),
    headcountId: latest.id,
  };
}

/**
 * The pure part of withHeadcount: with majorities on the members present
 * and no figure typed for this vote (null or left out), the count's
 * `present`; a typed figure, zero included, stays. The count is recorded
 * whatever the denominator, and none is recorded without a count or for
 * assent. The count is the latest of the assembly, whatever its day.
 *
 * `expectedHeadcountId` (CON-3) is the count the form showed (null: none):
 * when the latest becomes the base and is another, 409
 * `vote_headcount_changed`, so a count taken while its event had not
 * reached the console never decides a vote the Mesa saw on the previous
 * one. A typed figure, another denominator or assent take nothing from the
 * count and are never refused; left out, nothing is checked. The token is
 * never part of the vote returned.
 */
export function fillPresent(
  vote: VoteInput,
  latest: Pick<HeadcountRow, "id" | "present"> | null,
  settings: Pick<AssemblySettings, "denominator">,
): { vote: VoteInput; headcountId: string | null } {
  const { expectedHeadcountId, ...input } = vote;
  if (input.method === "assent") return { vote: input, headcountId: null };
  const fill = settings.denominator === "present" && input.present == null;
  if (fill && !headcountSeenHolds(expectedHeadcountId, latest)) {
    fail(
      409,
      "Se ha guardado un recuento de presentes nuevo: revisa la votación con él",
      { reason: VOTE_HEADCOUNT_CHANGED_REASON },
    );
  }
  if (!latest) return { vote: input, headcountId: null };
  return {
    vote: withHeadcountPresent(input, latest, settings),
    headcountId: latest.id,
  };
}

/**
 * Whether the latest count is still the one a form saw (CON-3, CON-8):
 * `expected` is the id it showed, null when it showed none; undefined (a
 * page of an earlier release, or a form that had not read the counts)
 * checks nothing.
 */
export function headcountSeenHolds(
  expected: string | null | undefined,
  latest: Pick<HeadcountRow, "id"> | null,
): boolean {
  return expected === undefined || expected === (latest?.id ?? null);
}
