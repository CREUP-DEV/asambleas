import { sql } from "drizzle-orm";
import {
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { assemblies } from "./assembly";
import { cuid } from "./common";

/**
 * The copy of an assembly's documentation in Google Drive
 * (server/utils/drive/*). Only the bindings live here: the files the
 * platform uploads carry their own identity in Drive (`properties`), so a
 * restored or cloned database never loses track of them. Whether the copy
 * runs at all, and with which account, comes from the environment only
 * (readDriveConfig): a clone of this database never writes to Drive.
 */

/** Summary of the last sync, shown with the assembly's Drive status. */
export interface DriveSyncSummary {
  files: number;
  created: number;
  updated: number;
  /** Renamed where they were. */
  renamed: number;
  moved: number;
  retired: number;
  /** Files a person had already put there under the same name. */
  covered: number;
  foldersCreated: number;
  /** Folders the platform made, renamed or moved. */
  foldersUpdated: number;
  foldersRetired: number;
}

/**
 * An assembly bound to its folder in the shared drive: the folder a
 * manager chose and the two the copy writes into, found by name under it
 * or created.
 */
export const driveAssemblies = pgTable("drive_assemblies", {
  assemblyId: text("assembly_id")
    .primaryKey()
    .references(() => assemblies.id, { onDelete: "cascade" }),
  rootFolderId: text("root_folder_id").notNull(),
  /** «01. Convocatoria(s)»: the convocatoria and the agenda. */
  convocationFolderId: text("convocation_folder_id").notNull(),
  /** «02. Documentación»: one folder per agenda item. */
  documentationFolderId: text("documentation_folder_id").notNull(),
  boundByUserId: text("bound_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  boundAt: timestamp("bound_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  /** The last sync that finished. */
  syncedAt: timestamp("synced_at", { withTimezone: true, mode: "date" }),
  /**
   * The newest event of the assembly that sync had read: a newer one means
   * the copy may be behind (the hourly reconcile).
   */
  syncedThrough: timestamp("synced_through", {
    withTimezone: true,
    mode: "date",
  }),
  lastSummary: jsonb("last_summary").$type<DriveSyncSummary>(),
  lastAttemptAt: timestamp("last_attempt_at", {
    withTimezone: true,
    mode: "date",
  }),
  /** A code (DriveErrorCode), never Drive's message. */
  lastError: text("last_error"),
  /** Failed syncs in a row; 0 after one that finishes. */
  failures: integer("failures").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull()
    .$onUpdate(() => sql`now()`),
});

/**
 * The folders the copy writes into below «02. Documentación», by what they
 * stand for (`slot`: an agenda item, a document's amendments, a «Retirados»
 * folder), never by name: names change with the agenda. `adopted` marks a
 * folder a person had made (bound by its name at first): the platform
 * writes into it but never renames, moves or trashes it.
 */
export const driveFolders = pgTable(
  "drive_folders",
  {
    id: text("id").primaryKey().$defaultFn(cuid),
    assemblyId: text("assembly_id")
      .notNull()
      .references(() => assemblies.id, { onDelete: "cascade" }),
    slot: text("slot").notNull(),
    folderId: text("folder_id").notNull(),
    /** The name it had when the platform last named or found it. */
    name: text("name").notNull(),
    /** The folder it sat in then. */
    parentFolderId: text("parent_folder_id").notNull(),
    adopted: boolean("adopted").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull()
      .$onUpdate(() => sql`now()`),
  },
  (table) => [
    unique("drive_folders_slot_unique").on(table.assemblyId, table.slot),
  ],
);
