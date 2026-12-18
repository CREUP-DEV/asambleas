import {
  pgTable,
  text,
  integer,
  timestamp,
  pgEnum,
  index,
  jsonb,
  boolean,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { cuid } from "./common";
import { users } from "./auth";
import { assemblies } from "./assembly";
import { headcounts } from "./headcounts";
import {
  DECISION_KINDS,
  DECISION_METHODS,
  VOTE_METHODS,
  VOTE_RESULTS,
  VOTE_SUBJECTS,
} from "../../../shared/constants/domain";
import type {
  AlternativesTieResolution,
  AlternativesWinnerOutcome,
} from "../../../shared/constants/domain";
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
export const decisionMethodEnum = pgEnum("decision_method", DECISION_METHODS);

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
