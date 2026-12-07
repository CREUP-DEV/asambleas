import {
  pgTable,
  text,
  integer,
  timestamp,
  pgEnum,
  index,
  jsonb,
  primaryKey,
  boolean,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { cuid } from "./common";
import { users } from "./auth";
import { members } from "./member";
import { agendaItems } from "./agendaItem";
import { amendments } from "./amendment";
import { assemblies } from "./assembly";
import { impersonations } from "./impersonation";
import {
  DECISION_KINDS,
  DECISION_METHODS,
  VOTE_METHODS,
  VOTE_RESULTS,
  VOTE_SUBJECTS,
  SPEAKING_TURN_STATUSES,
} from "../../../shared/constants/domain";
import {
  ATTENDANCE_MARKS,
  type HeadcountRevisionEntry,
  type HeadcountRevisionGuest,
} from "../../../shared/utils/headcount";
import type {
  AlternativesTieResolution,
  AlternativesWinnerOutcome,
} from "../../../shared/utils/alternativesVote";
import type { VoteBallot } from "../../../shared/utils/rollCall";
import type { StoredElectionRecord } from "../../../shared/utils/election";
import { majorityEnum } from "./document";

/** One option of a vote between alternatives: its amendments and votes. */
export interface VoteOptionRow {
  amendmentIds: string[];
  count: number;
}

export const voteMethodEnum = pgEnum("vote_method", VOTE_METHODS);
export const voteResultEnum = pgEnum("vote_result", VOTE_RESULTS);
export const voteSubjectEnum = pgEnum("vote_subject", VOTE_SUBJECTS);
export const decisionKindEnum = pgEnum("decision_kind", DECISION_KINDS);
export const speakingTurnStatusEnum = pgEnum(
  "speaking_turn_status",
  SPEAKING_TURN_STATUSES,
);
export const decisionMethodEnum = pgEnum("decision_method", DECISION_METHODS);
export const attendanceMarkEnum = pgEnum("attendance_mark", ATTENDANCE_MARKS);

/**
 * A headcount the Mesa takes during the session (at the start of each day,
 * after a break or whenever it decides): the members with a vote in the
 * room and those represented by a delegation, with the quorum it gave. The
 * figures are a snapshot of that moment, so a later roster sync or a change
 * of the quorum rules never rewrites a past count. Corrections keep the row
 * (optimistic lock on `updatedAt`).
 */
export const headcounts = pgTable(
  "headcounts",
  {
    id: text("id").primaryKey().$defaultFn(cuid),
    assemblyId: text("assembly_id")
      .notNull()
      .references(() => assemblies.id, { onDelete: "cascade" }),
    /** Active asociados when the count was taken. */
    eligible: integer("eligible").notNull(),
    /** Members in the room. */
    inRoom: integer("in_room").notNull(),
    /** Members represented through a delegation. */
    delegated: integer("delegated").notNull(),
    /** In the room plus delegated: the base of majorities on "present". */
    present: integer("present").notNull(),
    /** Members needed for quorum under the rules then in force. */
    required: integer("required").notNull(),
    note: text("note"),
    takenAt: timestamp("taken_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    takenByUserId: text("taken_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull()
      .$onUpdate(() => sql`now()`),
    /**
     * The last time a correction changed the count (who, delegations,
     * guests or note); for a count corrected before migration 0069, or by
     * the previous release without a kept version (`corrected_untracked`),
     * the time of its last recorded correction, changed or not, until a new
     * one changes it. null: never corrected, or corrected without changes
     * since 0069.
     */
    correctedAt: timestamp("corrected_at", {
      withTimezone: true,
      mode: "date",
    }),
    /**
     * Corrected before the platform kept the versions a correction replaces:
     * what it was before those corrections cannot be read. Set by migration
     * 0069 and, at each boot, for a count with no kept version that the
     * previous release corrected during a deploy or after a rollback
     * (backfillUntrackedCorrections); never by a correction, never cleared.
     * Such a correction after a kept version leaves it false and still reads
     * as part of the next kept one (loadHeadcountHistory).
     */
    correctedUntracked: boolean("corrected_untracked").notNull().default(false),
  },
  (table) => [
    index("idx_headcounts_assembly").on(table.assemblyId, table.takenAt),
  ],
);

/**
 * Who a headcount counted: one row per asociado in the room or represented
 * by a delegation, and per sectorial in the room (absent ones have none).
 * `delegateMemberId` is the member in the room that votes for a delegated
 * one. `voting` says the member had a vote when the count was taken, so a
 * correction never turns a sectorial into a vote.
 */
export const headcountEntries = pgTable(
  "headcount_entries",
  {
    headcountId: text("headcount_id")
      .notNull()
      .references(() => headcounts.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    mark: attendanceMarkEnum("mark").notNull(),
    delegateMemberId: text("delegate_member_id").references(() => members.id, {
      onDelete: "set null",
    }),
    voting: boolean("voting").notNull().default(true),
  },
  (table) => [primaryKey({ columns: [table.headcountId, table.memberId] })],
);

/**
 * The guests a headcount found in the room: accounts with the role
 * Invitado, given here by hand. They never vote nor count. `name` is the
 * account's name at the count, so the record reads the same if the account
 * is renamed or deleted (`userId` then goes null).
 */
export const headcountGuests = pgTable(
  "headcount_guests",
  {
    id: text("id").primaryKey().$defaultFn(cuid),
    headcountId: text("headcount_id")
      .notNull()
      .references(() => headcounts.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
  },
  (table) => [
    uniqueIndex("headcount_guests_user_unique").on(
      table.headcountId,
      table.userId,
    ),
  ],
);

/**
 * The version of a headcount that a correction replaced, with who corrected
 * it and when (`createdAt`), so who was in the room and who delegated before
 * can still be read. Who was there lives only here and in
 * headcount_entries/headcount_guests, never in an event. Goes with its
 * count.
 */
export const headcountRevisions = pgTable(
  "headcount_revisions",
  {
    id: text("id").primaryKey().$defaultFn(cuid),
    assemblyId: text("assembly_id")
      .notNull()
      .references(() => assemblies.id, { onDelete: "cascade" }),
    headcountId: text("headcount_id")
      .notNull()
      .references(() => headcounts.id, { onDelete: "cascade" }),
    inRoom: integer("in_room").notNull(),
    delegated: integer("delegated").notNull(),
    present: integer("present").notNull(),
    note: text("note"),
    /** The headcount_entries of that version: member ids only. */
    entries: jsonb("entries").$type<HeadcountRevisionEntry[]>().notNull(),
    /** Every guest it listed, a deleted account's (null userId) included. */
    guests: jsonb("guests").$type<HeadcountRevisionGuest[]>().notNull(),
    correctedByUserId: text("corrected_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    impersonationId: text("impersonation_id").references(
      () => impersonations.id,
      { onDelete: "set null" },
    ),
    /** When the correction replaced this version. */
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_headcount_revisions_headcount").on(
      table.headcountId,
      table.createdAt,
    ),
  ],
);

/** A vote recorded by the Mesa: counts, majority and the computed result. */
export const votes = pgTable(
  "votes",
  {
    id: text("id").primaryKey().$defaultFn(cuid),
    assemblyId: text("assembly_id")
      .notNull()
      .references(() => assemblies.id, { onDelete: "cascade" }),
    subjectType: voteSubjectEnum("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    method: voteMethodEnum("method").notNull(),
    inFavor: integer("in_favor").notNull().default(0),
    against: integer("against").notNull().default(0),
    /**
     * Show of hands, roll call and the portal; blank and invalid ballots
     * only in a secret vote (user's decision of 2026-11-19).
     */
    abstentions: integer("abstentions").notNull().default(0),
    blank: integer("blank").notNull().default(0),
    invalid: integer("invalid").notNull().default(0),
    /** Members present who cast nothing (votos no emitidos). */
    notCast: integer("not_cast").notNull().default(0),
    /** Members present with vote, when the denominator needs it. */
    present: integer("present"),
    /** The Mesa's headcount in force when the vote was recorded. */
    headcountId: text("headcount_id").references(() => headcounts.id, {
      onDelete: "set null",
    }),
    majority: majorityEnum("majority").notNull(),
    result: voteResultEnum("result").notNull(),
    note: text("note"),
    /** What an agenda item vote decides («Ratificación de la Mesa»). */
    question: text("question"),
    /** An assent vote nobody objected to when unanimity was asked. */
    unanimous: boolean("unanimous").notNull().default(false),
    /**
     * A vote between alternatives (decision kind "alternatives"): the
     * amendments of each option and its votes, in order (A, B…); null on
     * other votes, whose `inFavor` and `against` these replace (both 0).
     */
    options: jsonb("options").$type<VoteOptionRow[]>(),
    /** The option that won (its index); null when none did. */
    winningOption: integer("winning_option"),
    /**
     * What the Mesa did when no option won: every amendment rejected, or
     * none changed (shared/utils/alternativesVote.ts).
     */
    tieResolution: text("tie_resolution").$type<AlternativesTieResolution>(),
    /**
     * What the win did to the winning option's amendments: `keep` left them
     * undecided, only the others rejected (2026-11-21); null approved them,
     * as every vote before it did.
     */
    winnerOutcome: text("winner_outcome").$type<AlternativesWinnerOutcome>(),
    /**
     * A registered vote (roll call, user's decision of 2026-11-21): what
     * each delegation at the headcount voted, as named then; its counts
     * come from these. Null on every other vote, and always on a secret one.
     */
    ballots: jsonb("ballots").$type<VoteBallot[]>(),
    /**
     * A vote on a bloc of amendments (decision kind "bloc"): the amendments
     * it decided together, in text order. Null on every other vote.
     */
    blocAmendmentIds: jsonb("bloc_amendment_ids").$type<string[]>(),
    /**
     * An election in an agenda item's vote (user's decision of 2026-11-21):
     * its candidates, posts, marks per ballot, rule, votes and result. One
     * recorded before the posts were set apart has none (its posts were its
     * marks per ballot: electionWithPosts). Null on other votes.
     */
    election: jsonb("election").$type<StoredElectionRecord>(),
    recordedByUserId: text("recorded_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    recordedAt: timestamp("recorded_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull()
      .$onUpdate(() => sql`now()`),
    /**
     * An agenda item vote the Mesa voided: it stays, read as voided, and no
     * longer gives the item's result. Other votes count while pointed at.
     */
    voidedAt: timestamp("voided_at", { withTimezone: true, mode: "date" }),
    voidedByUserId: text("voided_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    index("idx_votes_assembly").on(table.assemblyId),
    index("idx_votes_subject").on(table.subjectType, table.subjectId),
  ],
);

/** Procedural decisions: admitting late amendments, unifying, agenda changes. */
export const decisions = pgTable(
  "decisions",
  {
    id: text("id").primaryKey().$defaultFn(cuid),
    assemblyId: text("assembly_id")
      .notNull()
      .references(() => assemblies.id, { onDelete: "cascade" }),
    kind: decisionKindEnum("kind").notNull(),
    method: decisionMethodEnum("method").notNull(),
    voteId: text("vote_id").references(() => votes.id, {
      onDelete: "set null",
    }),
    subjectIds: jsonb("subject_ids").$type<string[]>().notNull().default([]),
    note: text("note"),
    decidedByUserId: text("decided_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    decidedAt: timestamp("decided_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("idx_decisions_assembly").on(table.assemblyId)],
);

/**
 * Append-only history. Every state change of documents and amendments is
 * recorded here, which gives traceability and feeds live updates. Write it
 * only through recordEvent (server/utils/domain/events.ts).
 */
export const events = pgTable(
  "events",
  {
    id: text("id").primaryKey().$defaultFn(cuid),
    assemblyId: text("assembly_id")
      .notNull()
      .references(() => assemblies.id, { onDelete: "cascade" }),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    type: text("type").notNull(),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    actorUserId: text("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    actorMemberId: text("actor_member_id").references(() => members.id, {
      onDelete: "set null",
    }),
    /**
     * Set when an Admin did it while acting as the actor's account
     * (recordEvent takes it from the actor). The actor columns keep the
     * account acted as, so authorship and visibility stay its own.
     */
    impersonationId: text("impersonation_id").references(
      () => impersonations.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_events_entity").on(table.entityType, table.entityId),
    index("idx_events_assembly_created").on(table.assemblyId, table.createdAt),
    // Activity lists page by (created_at, id) descending: a backward scan.
    index("idx_events_actor_created").on(
      table.actorUserId,
      table.createdAt,
      table.id,
    ),
    index("idx_events_member_created").on(
      table.actorMemberId,
      table.createdAt,
      table.id,
    ),
    index("idx_events_impersonation")
      .on(table.impersonationId)
      .where(sql`${table.impersonationId} is not null`),
    // The Admin log without filters pages the whole table by (created_at, id).
    index("idx_events_created").on(table.createdAt, table.id),
    // "Mi miembro" also reads given types by their payload, newest first.
    index("idx_events_type_created").on(table.type, table.createdAt),
  ],
);

/**
 * Requests to speak the Mesa writes down during the session, in order. A
 * turn belongs to a member (who speaks for it) and, optionally, to the
 * agenda item being debated; `speaker` is the person's name when known.
 * When it takes the floor it is stamped with what is in debate then (the
 * item and the amendment), so the control sheet's «Intervinientes» name it
 * under the right row. A `noted` turn was written down by hand by whoever
 * notes the speakers (session:record_speakers or the Mesa): it says who
 * spoke on an item or an amendment, never for how long, and stays out of
 * the queue, the «Turnos de palabra» tab and every count of turns.
 */
export const speakingTurns = pgTable(
  "speaking_turns",
  {
    id: text("id").primaryKey().$defaultFn(cuid),
    assemblyId: text("assembly_id")
      .notNull()
      .references(() => assemblies.id, { onDelete: "cascade" }),
    agendaItemId: text("agenda_item_id").references(() => agendaItems.id, {
      onDelete: "set null",
    }),
    /** The amendment in debate when it took the floor, or noted on. */
    amendmentId: text("amendment_id").references(() => amendments.id, {
      onDelete: "set null",
    }),
    /** Written down by hand as having spoken: no queue, no times. */
    noted: boolean("noted").notNull().default(false),
    memberId: text("member_id").references(() => members.id, {
      onDelete: "set null",
    }),
    speaker: text("speaker"),
    status: speakingTurnStatusEnum("status").notNull().default("waiting"),
    /** Queue position among waiting turns; lower speaks first. */
    position: integer("position").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
    endedAt: timestamp("ended_at", { withTimezone: true, mode: "date" }),
    /** The time it has, when the Mesa gave it a limit; null for none. */
    limitSeconds: integer("limit_seconds"),
    /** Written down ahead of the queue (a point of order, an allusion). */
    priority: boolean("priority").notNull().default(false),
    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull()
      .$onUpdate(() => sql`now()`),
  },
  (table) => [
    index("idx_speaking_turns_assembly").on(table.assemblyId, table.status),
  ],
);
