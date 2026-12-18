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
import { assemblies } from "./assembly";
import { impersonations } from "./impersonation";
import { ATTENDANCE_MARKS } from "../../../shared/constants/domain";
import type {
  HeadcountRevisionEntry,
  HeadcountRevisionGuest,
} from "../../../shared/utils/headcount";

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
     * 0069, and by the boots of the releases up to 8a95a53 for a count the
     * release before 0069 corrected after it; never by a correction, never
     * cleared.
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
