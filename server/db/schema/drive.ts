import { sql } from "drizzle-orm";
import {
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { assemblies } from "./assembly";
import { cuid } from "./common";

/**
 * The copy of an assembly's documentation in Google Drive
 * (server/utils/drive/*). Only the bindings live here, and the items written
 * lately (drive_items): the files the platform uploads carry their own
 * identity in Drive (`appProperties`), so a restored or cloned database never
 * loses track of them. Whether the copy runs at all, and with which account,
 * comes from the environment only (readDriveConfig): a clone of this
 * database never writes to Drive.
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
export const driveAssemblies = pgTable(
  "drive_assemblies",
  {
    assemblyId: text("assembly_id")
      .primaryKey()
      .references(() => assemblies.id, { onDelete: "cascade" }),
    rootFolderId: text("root_folder_id").notNull(),
    /** Its name in Drive when it was bound, to show beside its link. */
    rootFolderName: text("root_folder_name"),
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
    /**
     * When the first of those failures happened (null once one finishes):
     * «Avisos» tells the managers after an hour of them, never from
     * `failures`, which pg-boss's retries raise within minutes.
     */
    failingSince: timestamp("failing_since", {
      withTimezone: true,
      mode: "date",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull()
      .$onUpdate(() => sql`now()`),
  },
  // One assembly per folder: two bindings of one folder would copy two
  // assemblies' documentation into the same «01»/«02» (drive_folder_bound).
  (table) => [
    unique("drive_assemblies_root_folder_unique").on(table.rootFolderId),
  ],
);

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

/**
 * The items in Drive the copy wrote to lately (made, uploaded, updated,
 * renamed, moved, retired), by their id. Drive's search answers what it had
 * indexed a minute or so earlier: the next sync reads these by id instead,
 * so it never uploads or makes again what the previous one just did. A row
 * goes once search shows the item and it has not been written to for a
 * while (DRIVE_ITEM_FRESH_MINUTES), or once the item is gone. A row under
 * an intent key (`intent:folder:…`, `intent:file:…`) is written before
 * something is made, in case Google's answer never comes: while it is
 * recent, the sync waits for search instead of making it a second time.
 */
export const driveItems = pgTable(
  "drive_items",
  {
    assemblyId: text("assembly_id")
      .notNull()
      .references(() => assemblies.id, { onDelete: "cascade" }),
    fileId: text("file_id").notNull(),
    /** What it stands for when written (its `creupSlot`), for reading. */
    slot: text("slot").notNull(),
    touchedAt: timestamp("touched_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.assemblyId, table.fileId] })],
);

/**
 * The folders an assembly's copy has written into (migration 0071): a row
 * goes in, committed, before a sync's first write to Drive in a run (made,
 * uploaded, renamed, moved or retired), never by a bind making «01»/«02»
 * nor by «Crear la carpeta». It says that something of the copy may be
 * under that root, which `drive_assemblies.last_attempt_at` only says once
 * a sync ends, and it is kept when the copy stops («Dejar de copiar»): no
 * foreign key to drive_assemblies, so binding the same folder again still
 * knows its copy is there. It goes with the assembly.
 */
export const driveWrittenRoots = pgTable(
  "drive_written_roots",
  {
    assemblyId: text("assembly_id")
      .notNull()
      .references(() => assemblies.id, { onDelete: "cascade" }),
    rootFolderId: text("root_folder_id").notNull(),
    writtenAt: timestamp("written_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.assemblyId, table.rootFolderId] })],
);
