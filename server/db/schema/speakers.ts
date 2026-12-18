import {
  pgTable,
  text,
  integer,
  timestamp,
  pgEnum,
  index,
  boolean,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { cuid } from "./common";
import { users } from "./auth";
import { members } from "./member";
import { agendaItems } from "./agendaItem";
import { amendments } from "./amendment";
import { assemblies } from "./assembly";
import { SPEAKING_TURN_STATUSES } from "../../../shared/constants/domain";

export const speakingTurnStatusEnum = pgEnum(
  "speaking_turn_status",
  SPEAKING_TURN_STATUSES,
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
