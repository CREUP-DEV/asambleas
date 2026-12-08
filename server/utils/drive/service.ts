import { readFile } from "node:fs/promises";
import {
  and,
  eq,
  inArray,
  like,
  ne,
  notInArray,
  notLike,
  or,
  sql,
} from "drizzle-orm";
import type { H3Event } from "h3";
import { db } from "../../db";
import {
  assemblies,
  driveAssemblies,
  driveFolders,
  driveItems,
  driveWrittenRoots,
  events,
} from "../../db/schema";
import {
  DRIVE_FOLDER_AMBIGUOUS_REASON,
  DRIVE_FOLDER_BOUND_REASON,
  DRIVE_FOLDER_NAME_INVALID_REASON,
  DRIVE_FOLDER_NOT_ASSEMBLY_REASON,
  DRIVE_FOLDER_NOT_FOUND_REASON,
  DRIVE_FOLDER_OUTSIDE_REASON,
  DRIVE_FOLDER_PENDING_REASON,
  DRIVE_TYPE_FOLDER_MISSING_REASON,
  DRIVE_UNAVAILABLE_REASON,
  DRIVE_UNCONFIGURED_REASON,
} from "../../../shared/constants/errorReasons";
import { AUDIT_ACTIONS } from "../../../shared/constants/activity";
import type { DriveFailureCode } from "../../../shared/constants/drive";
import type {
  AssemblyDriveDto,
  AssemblyDrivePreviewDto,
} from "../../../shared/types/api";
import { fail } from "../core/http";
import { errorSummary } from "../errors";
import { isStale, staleWriteError } from "../optimisticLock";
import { logInfo } from "../core/logger";
import type { Actor } from "../domain/actor";
import { recordAudit } from "../domain/audit";
import { createTranslator, loadExportLabels } from "../export/labels";
import { availablePackageEntries, sourcePath } from "../export/package/sources";
import {
  currentPackagePlan,
  packagePrebuildScheduled,
  packageStatus,
  requestPackage,
} from "../export/package/service";
import {
  cleanDriveFolderName,
  DRIVE_TYPE_FOLDER_NAMES,
  isDriveAssemblyFolderName,
} from "../../../shared/utils/driveFolderName";
import type { AssemblyType } from "../../../shared/constants/assemblyTypes";
import { readDriveConfig, type DriveConfig } from "./config";
import {
  assemblyFolderRefusal,
  DRIVE_ROOT_SLOT,
  findOrMakeAssemblyFolder,
  type DriveFolderRefusal,
  type DriveRootResult,
} from "./root";
import { driveFolderUrl, parseDriveFolderId } from "./link";
import {
  DRIVE_FOLDER_MIME,
  DriveError,
  DriveRestClient,
  type DriveApi,
} from "./client";
import {
  convocationFolderName,
  DOCUMENTATION_FOLDER_NAME,
  isConvocationFolderName,
  isDocumentationFolderName,
  planDrive,
  type DrivePlan,
} from "./plan";
import {
  assertBoundFolders,
  driveSummaryChanged,
  DriveSyncAborted,
  DRIVE_INTENT_PREFIX,
  intentKey,
  PROPERTY_ASSEMBLY,
  PROPERTY_SLOT,
  syncDrive,
  type DriveSyncStore,
  type DriveSyncResult,
} from "./sync";

/**
 * The copy of an assembly's documentation in Google Drive: binding an
 * assembly to its folder, a sync (the queue's job, queue.ts) and what one
 * would do (the preview). The package (server/utils/export/package) says
 * what is public and renders it; plan.ts and sync.ts put it in Drive.
 */

/** The package the copy reads: Spanish, with the Word versions, justified. */
export const DRIVE_PACKAGE = { editable: true, justified: true } as const;

/**
 * Events that never change what the copy holds (the live session, turns,
 * headcounts, the control sheet, the room): the trigger and the hourly
 * check skip them.
 */
export const DRIVE_IGNORED_ENTITIES = [
  "live",
  "speakers",
  "headcount",
  "control_sheet",
  "seating",
  "projection",
] as const;

let apiFactory: (config: DriveConfig) => DriveApi = (config) =>
  new DriveRestClient(config);

/** Swaps the Drive client (tests only). */
export function setDriveApiFactoryForTests(
  factory: ((config: DriveConfig) => DriveApi) | null,
): void {
  apiFactory = factory ?? ((config) => new DriveRestClient(config));
}

/**
 * How long an item the copy wrote to is read by its id rather than trusted
 * to Drive's search, which shows a change a minute or so late.
 */
export const DRIVE_ITEM_FRESH_MINUTES = 15;

async function forgetDriveItems(
  assemblyId: string,
  fileIds: string[],
): Promise<void> {
  if (fileIds.length === 0) return;
  await db
    .delete(driveItems)
    .where(
      and(
        eq(driveItems.assemblyId, assemblyId),
        inArray(driveItems.fileId, fileIds),
      ),
    );
}

/** An item written to now (drive_items): read by its id for a while. */
async function recordDriveItem(
  assemblyId: string,
  fileId: string,
  slot: string,
): Promise<void> {
  await db
    .insert(driveItems)
    .values({ assemblyId, fileId, slot })
    .onConflictDoUpdate({
      target: [driveItems.assemblyId, driveItems.fileId],
      set: { slot, touchedAt: sql`now()` },
    });
}

/**
 * The folders found or made for an assembly bound to `rootFolderId`, and the
 * items it wrote to lately. A folder saved after the assembly was unbound,
 * or bound elsewhere, stops the sync instead of leaving rows behind.
 */
function syncStore(assemblyId: string, rootFolderId: string): DriveSyncStore {
  return {
    async load() {
      const rows = await db
        .select()
        .from(driveFolders)
        .where(eq(driveFolders.assemblyId, assemblyId));
      return new Map(
        rows.map((row) => [
          row.slot,
          {
            slot: row.slot,
            folderId: row.folderId,
            name: row.name,
            parentFolderId: row.parentFolderId,
            adopted: row.adopted,
          },
        ]),
      );
    },
    async save(binding) {
      await db.transaction(async (tx) => {
        // The assembly's row first, as markWritten and the deletion take
        // it: the folder's row checks its foreign key on the assembly
        // (KEY SHARE), so taking the binding before it would wait on a
        // deletion that waits on the binding (its cascade).
        const [assembly] = await tx
          .select({ id: assemblies.id })
          .from(assemblies)
          .where(eq(assemblies.id, assemblyId))
          .for("key share");
        if (!assembly) throw new DriveSyncAborted();
        const [bound] = await tx
          .select({ root: driveAssemblies.rootFolderId })
          .from(driveAssemblies)
          .where(eq(driveAssemblies.assemblyId, assemblyId))
          .for("share");
        if (bound?.root !== rootFolderId) throw new DriveSyncAborted();
        await tx
          .insert(driveFolders)
          .values({ assemblyId, ...binding })
          .onConflictDoUpdate({
            target: [driveFolders.assemblyId, driveFolders.slot],
            set: {
              folderId: binding.folderId,
              name: binding.name,
              parentFolderId: binding.parentFolderId,
              adopted: binding.adopted,
            },
          });
      });
    },
    async remove(slot) {
      await db
        .delete(driveFolders)
        .where(
          and(
            eq(driveFolders.assemblyId, assemblyId),
            eq(driveFolders.slot, slot),
          ),
        );
    },
    async loadItems() {
      // Measured by the database's clock, the one that stamped them. The
      // assembly's own folder («Crear la carpeta») is not the sync's: it
      // carries none of its marks, and its rows keep a retry from making
      // it twice (createAssemblyDriveFolder).
      return db
        .select({
          fileId: driveItems.fileId,
          recent: sql<boolean>`${driveItems.touchedAt} > now() - make_interval(mins => ${DRIVE_ITEM_FRESH_MINUTES})`,
        })
        .from(driveItems)
        .where(
          and(
            eq(driveItems.assemblyId, assemblyId),
            ne(driveItems.slot, DRIVE_ROOT_SLOT),
          ),
        );
    },
    async touchItem(fileId, slot) {
      await recordDriveItem(assemblyId, fileId, slot);
    },
    async forgetItems(fileIds) {
      await forgetDriveItems(assemblyId, fileIds);
    },
    async markWritten() {
      await db.transaction(async (tx) => {
        // The assembly's row first, as its deletion takes it (FOR UPDATE,
        // index.delete.ts) before the binding goes with it: a deletion
        // under way keeps this waiting and then finds nothing, and one
        // after it reads the row this commits (driveRetractionPending).
        const [assembly] = await tx
          .select({ id: assemblies.id })
          .from(assemblies)
          .where(eq(assemblies.id, assemblyId))
          .for("key share");
        if (!assembly) throw new DriveSyncAborted();
        const [bound] = await tx
          .select({ root: driveAssemblies.rootFolderId })
          .from(driveAssemblies)
          .where(eq(driveAssemblies.assemblyId, assemblyId))
          .for("share");
        if (bound?.root !== rootFolderId) throw new DriveSyncAborted();
        await tx
          .insert(driveWrittenRoots)
          .values({ assemblyId, rootFolderId })
          .onConflictDoNothing();
      });
    },
  };
}

/**
 * Whether the copy may have written into the binding's folder: a sync ran
 * (or failed) for it (`last_attempt_at`, which the previous release still
 * sets after a rollback), or one began writing there
 * (drive_written_roots, recorded before its first write and kept across
 * «Dejar de copiar»). `d` is the drive_assemblies row. The one test the
 * retraction (isRetraction), the deletion's check (driveRetractionPending),
 * the hourly check (assembliesBehind) and the panel (`copyWritten`) read.
 */
export const DRIVE_COPY_WRITTEN = sql`(d.last_attempt_at is not null or exists (
  select 1 from drive_written_roots w
  where w.assembly_id = d.assembly_id and w.root_folder_id = d.root_folder_id
))`;

/**
 * Once per boot (server/plugins/drive-written-roots.ts), what migration
 * 0071 did: every binding a sync ran (or failed) for (`last_attempt_at`)
 * gets its folder in drive_written_roots. The previous release sets
 * `last_attempt_at` but never writes that table, so a binding it synced
 * first (while a deploy applies the migrations with the old container still
 * serving, or after `scripts/rollback.sh --force`) would lose that its copy
 * wrote there once «Dejar de copiar» drops the binding. Running it again
 * changes nothing. Returns how many folders it recorded.
 */
export async function backfillDriveWrittenRoots(): Promise<number> {
  const result = await db.execute(sql`
    insert into drive_written_roots (assembly_id, root_folder_id)
    select assembly_id, root_folder_id from drive_assemblies
    where last_attempt_at is not null
    on conflict do nothing
  `);
  const recorded = result.rowCount ?? 0;
  if (recorded > 0) logInfo("drive.written_backfill", { folders: recorded });
  return recorded;
}

/**
 * How far the copy can say it is up to date: the newest event that may
 * change what it holds, as Postgres writes it (a Date would cut its
 * microseconds, and the hourly check would find that same event newer than
 * the copy every time), but never past the start of a write transaction
 * still open: an event it has written, stamped before it commits, would
 * otherwise stay behind the mark for good.
 */
async function latestEventAt(assemblyId: string): Promise<string | null> {
  const [row] = await db
    .select({
      at: sql<string | null>`least(
        max(${events.createdAt}),
        (select min(xact_start) - interval '1 microsecond'
          from pg_stat_activity
          where datname = current_database()
            and backend_xid is not null
            and pid <> pg_backend_pid())
      )::text`,
    })
    .from(events)
    .where(
      and(
        eq(events.assemblyId, assemblyId),
        notInArray(events.entityType, [...DRIVE_IGNORED_ENTITIES]),
      ),
    );
  return row?.at ?? null;
}

async function loadBinding(assemblyId: string) {
  const [row] = await db
    .select()
    .from(driveAssemblies)
    .where(eq(driveAssemblies.assemblyId, assemblyId));
  return row ?? null;
}

export type DriveSyncOutcome =
  | { status: "unconfigured" | "unbound" | "hidden" }
  /**
   * Synced what was on disk, with pieces still rendering in the package's
   * build. The folder the assembly was bound to then and the plan synced,
   * so the wait is counted for that binding and that plan.
   */
  | {
      status: "waiting";
      rootFolderId: string;
      fingerprint: string;
      result: DriveSyncResult;
    }
  | { status: "done"; result: DriveSyncResult };

/**
 * Where the package's rendered pieces stand for a sync:
 * - `whole`: all on disk;
 * - `building`: its build is queued or running;
 * - `scheduled`: a build ahead waits for the changes to settle
 *   (packagePrebuildScheduled), and the change that scheduled it also
 *   queues a sync after it (onDriveLiveMessage);
 * - `failed`: its build failed and is not asked for again yet.
 */
export type DrivePackagePieces = "whole" | "building" | "scheduled" | "failed";

/**
 * How often a sync asks again for a package whose build failed: a little
 * under an hour, so each hourly check (at minute 17) that comes back for
 * the failure may ask once more.
 */
export const DRIVE_PACKAGE_RETRY_MS = 55 * 60_000;

/** When a sync last asked again for each assembly's failed package, in this process. */
const packageRetries = new Map<string, number>();

/**
 * Asks the package's build for the pieces a sync is missing, unless a build
 * ahead is scheduled (it renders them once the changes settle), and a
 * failed build at most once per DRIVE_PACKAGE_RETRY_MS: one piece that never
 * renders would otherwise keep the only package worker busy. Exported for
 * tests.
 */
export async function askForPackagePieces(
  assemblyId: string,
): Promise<Exclude<DrivePackagePieces, "whole">> {
  if (packagePrebuildScheduled(assemblyId)) return "scheduled";
  const status = await packageStatus(assemblyId, "es", DRIVE_PACKAGE);
  // No longer public since it was planned: never the package's failure, and
  // the next run answers `hidden`.
  if (!status || status.status === "building") return "building";
  if (status.status === "failed") {
    const last = packageRetries.get(assemblyId);
    if (last !== undefined && Date.now() - last < DRIVE_PACKAGE_RETRY_MS) {
      return "failed";
    }
    packageRetries.set(assemblyId, Date.now());
  }
  const after = await requestPackage(assemblyId, "es", DRIVE_PACKAGE);
  if (!after || after.status === "building") return "building";
  // Ready while a piece is missing (gone from disk): no build will render
  // it, as a part of the package reads it (packagePartStatus).
  return "failed";
}

/**
 * What a sync that ran leaves in the binding's failure columns:
 * - `clear`: a copy now whole, or one only behind for Drive's sake (a
 *   deferred item, an uploaded PDF lost), clears any failure;
 * - `package`: a piece missing because the package failed is one more
 *   failure in a row, `package`, so the panel says why and «Avisos» tells
 *   the managers once it lasts;
 * - `keepPackage`: pieces still rendering leave a `package` failure as it
 *   is (its count and since when), until a copy is whole; any other is
 *   cleared, as Drive answered.
 */
export function driveFailureAfterSync(
  complete: boolean,
  pieces: DrivePackagePieces,
): "clear" | "package" | "keepPackage" {
  if (complete || pieces === "whole") return "clear";
  if (pieces === "failed") return "package";
  return "keepPackage";
}

/**
 * One sync of an assembly (or, with `dryRun`, what it would do). Writes
 * nothing to Drive unless this server is configured and the assembly bound
 * and public. A rendered piece missing on disk is asked of the package's
 * build (askForPackagePieces) while what is there is copied: its file in
 * Drive, if any, stays as it is (still planned, never retired), and the
 * copy is not up to date until it arrives (syncedThrough stays). A draft a
 * sync ran for before (back in draft) is synced with an empty plan, so
 * what the copy put in Drive goes to «Retirados» until it is convened
 * again (syncBound). A sync that fails records it against the binding it
 * ran for (recordDriveFailure), never against one made since.
 */
export async function runDriveSync(
  assemblyId: string,
  options: { dryRun?: boolean } = {},
): Promise<DriveSyncOutcome> {
  const dryRun = options.dryRun ?? false;
  const config = readDriveConfig();
  if (!config) return { status: "unconfigured" };
  const binding = await loadBinding(assemblyId);
  if (!binding) return { status: "unbound" };
  try {
    return await syncBound(assemblyId, binding, config, dryRun);
  } catch (error) {
    // Unbound, or bound elsewhere, while it ran: its failure is not the new
    // binding's.
    if (!(error instanceof DriveSyncAborted) && !dryRun) {
      const now = await loadBinding(assemblyId);
      if (now?.rootFolderId !== binding.rootFolderId) {
        throw new DriveSyncAborted();
      }
      if (error instanceof DriveError) {
        // A refusal is not retried: if it cannot be recorded, the job fails
        // and pg-boss tries again instead of losing it.
        await recordDriveFailure(assemblyId, binding.rootFolderId, error.code);
      } else {
        await recordDriveFailure(
          assemblyId,
          binding.rootFolderId,
          "error",
        ).catch(() => undefined);
      }
    }
    throw error;
  }
}

/** A retraction's plan: nothing wanted, so everything the copy made is retired. */
const EMPTY_DRIVE_PLAN: DrivePlan = { folders: [], files: [] };

/**
 * Whether a package plan that came back null is a retraction: the assembly
 * read explicitly as a draft, and the copy may have written into this
 * binding's folder (DRIVE_COPY_WRITTEN: a sync ran or failed for it, or one
 * began writing there, also before a «Dejar de copiar» and the same folder
 * bound again). Never only because the plan is null (gone, or any other
 * reason): that would retire a whole copy.
 */
async function isRetraction(
  assemblyId: string,
  binding: { rootFolderId: string },
): Promise<boolean> {
  const rows = await db.execute<{ status: string; written: boolean }>(sql`
    select a.status, ${DRIVE_COPY_WRITTEN} as written
    from drive_assemblies d
    join assemblies a on a.id = d.assembly_id
    where d.assembly_id = ${assemblyId}
      and d.root_folder_id = ${binding.rootFolderId}
  `);
  const row = rows.rows[0];
  return row?.status === "draft" && row.written === true;
}

async function syncBound(
  assemblyId: string,
  binding: NonNullable<Awaited<ReturnType<typeof loadBinding>>>,
  config: DriveConfig,
  dryRun: boolean,
): Promise<DriveSyncOutcome> {
  // When the state copied was read: the hourly check compares the agenda's
  // «final» milestone with it, not with when the upload ended.
  const readAt = new Date();
  const through = await latestEventAt(assemblyId);
  // The state is loaded after `through` is read, never taken from before it:
  // a cached load begun while it was read could miss an event it counts, and
  // syncedThrough would move past a change never copied.
  const loadedSince = Date.now();
  const planned = await currentPackagePlan(
    assemblyId,
    "es",
    DRIVE_PACKAGE,
    loadedSince,
  );
  // Back in draft after a copy: an empty plan retires what it put there,
  // and a full one brings the same files back once it is convened again.
  const retracted = !planned && (await isRetraction(assemblyId, binding));
  if (!planned && !retracted) return { status: "hidden" };
  let pieces: DrivePackagePieces = "whole";
  if (planned) {
    // Null while a rendered piece is missing (an uploaded PDF lost is not
    // the build's). The plan stays whole either way: a piece missing is
    // still wanted, so its file in Drive is never retired.
    const available = await availablePackageEntries(
      assemblyId,
      planned.plan.entries,
    );
    if (available) packageRetries.delete(assemblyId);
    else if (!dryRun) pieces = await askForPackagePieces(assemblyId);
  }

  const api = apiFactory(config);
  // The copy's names are Spanish (planDrive); its strings load here.
  if (planned) await loadExportLabels("es");
  await assertBoundFolders(api, config.sharedDriveId, [
    binding.rootFolderId,
    binding.convocationFolderId,
    binding.documentationFolderId,
  ]);
  const result = await syncDrive({
    assemblyId,
    sharedDriveId: config.sharedDriveId,
    convocationFolderId: binding.convocationFolderId,
    documentationFolderId: binding.documentationFolderId,
    plan: planned
      ? planDrive(planned.source, planned.plan, createTranslator("es"))
      : EMPTY_DRIVE_PLAN,
    api,
    store: syncStore(assemblyId, binding.rootFolderId),
    guard: dryRun ? undefined : bindingGuard(assemblyId, binding.rootFolderId),
    readPiece: async (spec) => {
      try {
        return await readFile(sourcePath(assemblyId, spec.entry));
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
        // A preview counts a piece the build will render as an upload.
        return dryRun && spec.entry.piece.kind !== "file"
          ? Buffer.alloc(0)
          : null;
      }
    },
    dryRun,
  });
  if (dryRun) return { status: "done", result };

  // A file missing on disk leaves the copy behind: the hourly check comes
  // back to it (syncedThrough stays where it was).
  const complete =
    result.deferred.length === 0 &&
    !result.operations.some((op) => op.kind === "missing");
  const failure = driveFailureAfterSync(complete, pieces);
  const packageFailed = sql`${driveAssemblies.lastError} = 'package'`;
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(driveAssemblies)
      .set({
        // A retraction copies nothing: a copy never finished stays «never
        // copied», so the first copy is told once the assembly is convened.
        ...(retracted && binding.syncedAt === null ? {} : { syncedAt: readAt }),
        lastAttemptAt: new Date(),
        ...(complete
          ? {
              syncedThrough: through ? sql`${through}::timestamptz` : null,
            }
          : {}),
        lastSummary: result.summary,
        ...(failure === "clear"
          ? { lastError: null, failures: 0, failingSince: null }
          : failure === "package"
            ? {
                lastError: "package",
                failures: sql`${driveAssemblies.failures} + 1`,
                failingSince: sql`coalesce(${driveAssemblies.failingSince}, now())`,
              }
            : {
                lastError: sql`case when ${packageFailed} then ${driveAssemblies.lastError} end`,
                failures: sql`case when ${packageFailed} then ${driveAssemblies.failures} else 0 end`,
                failingSince: sql`case when ${packageFailed} then ${driveAssemblies.failingSince} end`,
              }),
      })
      .where(
        and(
          eq(driveAssemblies.assemblyId, assemblyId),
          eq(driveAssemblies.rootFolderId, binding.rootFolderId),
        ),
      )
      .returning({ assemblyId: driveAssemblies.assemblyId });
    // Unbound, or bound elsewhere, while it ran: nothing to record here.
    if (updated.length === 0) return;
    if (driveSummaryChanged(result.summary)) {
      await recordAudit(tx, {
        actor: null,
        source: "system",
        action: AUDIT_ACTIONS.DRIVE_SYNC,
        targetType: "assembly",
        targetId: assemblyId,
        assemblyId,
        after: { ...result.summary },
      });
    }
  });
  logInfo("drive.sync", {
    assemblyId,
    ...(retracted ? { retracted: true } : {}),
    ...result.summary,
    ...(complete ? {} : { pieces }),
  });
  // The job comes back for pieces being built; a build ahead brings its own
  // sync after it, and a failed one waits for the hourly check.
  if (planned && pieces === "building" && !complete) {
    return {
      status: "waiting",
      rootFolderId: binding.rootFolderId,
      fingerprint: planned.plan.fingerprint,
      result,
    };
  }
  return { status: "done", result };
}

/**
 * Throws DriveSyncAborted before a write once the assembly is no longer
 * bound to `rootFolderId` (unbound, or bound to another folder). Read at
 * most every few seconds.
 */
const GUARD_INTERVAL_MS = 3000;

function bindingGuard(
  assemblyId: string,
  rootFolderId: string,
): () => Promise<void> {
  let checkedAt = 0;
  return async () => {
    if (Date.now() - checkedAt < GUARD_INTERVAL_MS) return;
    const [row] = await db
      .select({ root: driveAssemblies.rootFolderId })
      .from(driveAssemblies)
      .where(eq(driveAssemblies.assemblyId, assemblyId));
    if (row?.root !== rootFolderId) throw new DriveSyncAborted();
    checkedAt = Date.now();
  };
}

/**
 * A sync that failed: its code and one more failure in a row, on the
 * binding to `rootFolderId` only (bound elsewhere since, the new binding
 * starts clean).
 */
export async function recordDriveFailure(
  assemblyId: string,
  rootFolderId: string,
  code: DriveFailureCode,
): Promise<void> {
  await db
    .update(driveAssemblies)
    .set({
      lastAttemptAt: new Date(),
      lastError: code,
      failures: sql`${driveAssemblies.failures} + 1`,
      failingSince: sql`coalesce(${driveAssemblies.failingSince}, now())`,
    })
    .where(
      and(
        eq(driveAssemblies.assemblyId, assemblyId),
        eq(driveAssemblies.rootFolderId, rootFolderId),
      ),
    );
}

/**
 * Whether a bound draft's retraction has not run yet: the copy may have
 * written into the binding's folder (DRIVE_COPY_WRITTEN, the test
 * isRetraction reads, so the retraction that clears this always runs), and
 * no complete sync since its latest move into draft (its
 * `assembly_status_changed` event to `draft` after `synced_through`, which
 * a complete sync moves to at least that event). Deleting it then would
 * leave its files in place under an assembly that no longer exists. Only
 * that move counts: an edit to the draft after its retraction publishes
 * nothing, so it never blocks the deletion, and a draft never convened has
 * no such event. False without the configuration or a binding. The
 * deletion reads it in its transaction, with the assembly's row locked
 * (`executor`), so a sync that starts writing meanwhile is either seen
 * here or finds the assembly gone before it writes (markWritten).
 */
export async function driveRetractionPending(
  assemblyId: string,
  executor: typeof db | Tx = db,
): Promise<boolean> {
  if (!readDriveConfig()) return false;
  const rows = await executor.execute<{ pending: boolean }>(sql`
    select exists (
      select 1 from drive_assemblies d
      where d.assembly_id = ${assemblyId}
        and ${DRIVE_COPY_WRITTEN}
        and exists (
          select 1 from events e
          where e.assembly_id = d.assembly_id
            and e.type = 'assembly_status_changed'
            and e.payload->>'to' = 'draft'
            and e.created_at > coalesce(d.synced_through, '-infinity'::timestamptz)
        )
    ) as pending
  `);
  return rows.rows[0]?.pending === true;
}

// Endpoints ---------------------------------------------------------------------

export async function loadAssemblyDrive(
  assemblyId: string,
): Promise<AssemblyDriveDto> {
  const binding = await loadBinding(assemblyId);
  const folders = binding
    ? await db
        .select({
          slot: driveFolders.slot,
          folderId: driveFolders.folderId,
          name: driveFolders.name,
          adopted: driveFolders.adopted,
        })
        .from(driveFolders)
        .where(
          and(
            eq(driveFolders.assemblyId, assemblyId),
            like(driveFolders.slot, `${ITEM_FOLDER_PREFIX}%`),
            // The agenda's first level: a sub-item's folder is inside it.
            eq(driveFolders.parentFolderId, binding.documentationFolderId),
          ),
        )
    : [];
  const copyWritten = binding
    ? (
        await db.execute<{ written: boolean }>(sql`
          select ${DRIVE_COPY_WRITTEN} as written
          from drive_assemblies d
          where d.assembly_id = ${assemblyId}
        `)
      ).rows[0]?.written === true
    : false;
  return {
    configured: readDriveConfig() !== null,
    bound: binding !== null,
    folderUrl: binding ? driveFolderUrl(binding.rootFolderId) : null,
    folderName: binding?.rootFolderName ?? null,
    boundAt: binding?.boundAt.toISOString() ?? null,
    syncedAt: binding?.syncedAt?.toISOString() ?? null,
    lastAttemptAt: binding?.lastAttemptAt?.toISOString() ?? null,
    copyWritten,
    lastError: (binding?.lastError as DriveFailureCode | null) ?? null,
    failures: binding?.failures ?? 0,
    failingSince: binding?.failingSince?.toISOString() ?? null,
    summary: binding?.lastSummary ?? null,
    folders: folders
      .map((folder) => ({
        slot: folder.slot,
        name: folder.name,
        url: driveFolderUrl(folder.folderId),
        adopted: folder.adopted,
      }))
      .sort((a, b) => FOLDER_ORDER.compare(a.name, b.name)),
  };
}

/** An agenda item's folder (DriveFolderSpec.slot). */
const ITEM_FOLDER_PREFIX = "item:";

/** The agenda items' folders, as Drive lists them: «2.» before «10.». */
const FOLDER_ORDER = new Intl.Collator("es", { numeric: true });

/**
 * A bind or an unbind sent with the binding it read (`boundAt`, null when
 * it read none) that is no longer the stored one: someone bound or unbound
 * since. A sync never moves `boundAt`, so a page left open stays valid.
 */
function assertBindingRead(
  stored: { boundAt: Date } | null | undefined,
  sent: string | null,
): void {
  if (isStale(stored?.boundAt ?? null, sent)) {
    throw staleWriteError("La vinculación con Drive cambió desde que se leyó");
  }
}

function requireConfig(): DriveConfig {
  const config = readDriveConfig();
  if (!config) {
    fail(409, "La copia en Drive no está configurada en este servidor", {
      reason: DRIVE_UNCONFIGURED_REASON,
    });
  }
  return config!;
}

/** A Drive failure during a request: 502 with its code. */
function driveRefusal(error: unknown): never {
  if (error instanceof DriveError) {
    fail(502, "Google Drive no ha respondido como se esperaba", {
      reason: DRIVE_UNAVAILABLE_REASON,
      code: error.code,
    });
  }
  throw error;
}

/**
 * Binds the assembly to its folder in the shared drive: the folder must be
 * there, in the configured drive, an assembly's own (never the drive's
 * root, a folder at its top, one carrying the copy's marks, a «01»/«02»/
 * «Retirados» by name, another assembly's by name, nor one the database
 * knows inside an assembly's tree: 422 `drive_folder_not_assembly`,
 * assemblyFolderRefusal and assertFolderFree) and no other assembly's
 * binding (409 `drive_folder_bound`, `data.holder`), all before
 * anything is made. Its «01. Convocatoria(s)» and «02. Documentación» are
 * found by name or made. Binding another folder forgets the folders found
 * under the old one and starts never synced (no `lastAttemptAt` either).
 * Audit `drive.bind`; a sync follows.
 */
export async function bindAssemblyDrive(
  actor: Actor,
  assembly: { id: string; type: string; number: number },
  input: { folder: string; boundAt: string | null },
  event: H3Event,
): Promise<AssemblyDriveDto> {
  const config = requireConfig();
  const folderId = parseDriveFolderId(input.folder);
  if (!folderId) {
    fail(422, "No es un enlace a una carpeta de Drive", {
      reason: DRIVE_FOLDER_NOT_FOUND_REASON,
    });
  }
  // Before Drive is touched; checked again under the row's lock.
  assertBindingRead(await loadBinding(assembly.id), input.boundAt);
  return bindFolder(
    actor,
    assembly,
    {
      config,
      api: apiFactory(config),
      folderId: folderId!,
      boundAt: input.boundAt,
    },
    event,
  );
}

/**
 * The bind itself, once the folder's id is known (pasted, or found or made
 * by createAssemblyDriveFolder): the checks on the folder (an assembly's
 * own, bound to no other assembly: checked before «01»/«02» are made, and
 * again in the transaction, under the unique `root_folder_id`), «01»/«02»,
 * the binding and its audit.
 */
async function bindFolder(
  actor: Actor,
  assembly: { id: string; type: string; number: number },
  input: {
    config: DriveConfig;
    api: DriveApi;
    folderId: string;
    boundAt: string | null;
  },
  event: H3Event,
): Promise<AssemblyDriveDto> {
  const { config, api, folderId } = input;
  let convocationFolderId: string;
  let documentationFolderId: string;
  let rootFolderName: string;
  try {
    const root = await api.getFile(folderId);
    if (!root || root.trashed || root.mimeType !== DRIVE_FOLDER_MIME) {
      fail(422, "La carpeta no existe o la cuenta no la ve", {
        reason: DRIVE_FOLDER_NOT_FOUND_REASON,
      });
    }
    if (root!.driveId !== config.sharedDriveId) {
      fail(422, "La carpeta no está en la unidad compartida configurada", {
        reason: DRIVE_FOLDER_OUTSIDE_REASON,
      });
    }
    // Before anything is made under it.
    const refusal = assemblyFolderRefusal(
      root!,
      config.sharedDriveId,
      assembly,
    );
    if (refusal) failNotAssembly(refusal);
    await assertFolderFree(db, assembly.id, folderId);
    rootFolderName = root!.name;
    const children = (await api.listChildren(folderId)).filter(
      (file) => file.mimeType === DRIVE_FOLDER_MIME,
    );
    const previous = await loadBinding(assembly.id);
    /**
     * The «01»/«02» the platform made under this folder before (this
     * binding's, or one a bind made lately), read by id: the listing above
     * may not show a folder made a minute ago.
     */
    const madeBefore = async (slot: string): Promise<string | undefined> => {
      const ids = new Set<string>();
      if (previous?.rootFolderId === folderId) {
        ids.add(
          slot === "convocation"
            ? previous.convocationFolderId
            : previous.documentationFolderId,
        );
      }
      const rows = await db
        .select({ fileId: driveItems.fileId })
        .from(driveItems)
        .where(
          and(
            eq(driveItems.assemblyId, assembly.id),
            eq(driveItems.slot, slot),
            notLike(driveItems.fileId, `${DRIVE_INTENT_PREFIX}%`),
          ),
        );
      for (const row of rows) ids.add(row.fileId);
      for (const id of ids) {
        const folder = await api.getFile(id);
        if (
          folder &&
          !folder.trashed &&
          folder.mimeType === DRIVE_FOLDER_MIME &&
          folder.parents.includes(folderId)
        ) {
          return folder.id;
        }
      }
      // A bind a moment ago asked for it and got no answer: it may be there,
      // and the listing cannot show it yet. Better to ask to try again.
      const [pending] = await db
        .select({ fileId: driveItems.fileId })
        .from(driveItems)
        .where(
          and(
            eq(driveItems.assemblyId, assembly.id),
            eq(driveItems.fileId, intentKey("folder", slot)),
            sql`${driveItems.touchedAt} > now() - make_interval(mins => ${DRIVE_ITEM_FRESH_MINUTES})`,
          ),
        );
      if (pending) throw new DriveError("unavailable");
      return undefined;
    };
    const ensure = async (
      slot: string,
      name: string,
      matches: (name: string) => boolean,
    ) => {
      const found =
        children.find((file) => matches(file.name))?.id ??
        (await madeBefore(slot));
      if (found) return found;
      const intent = intentKey("folder", slot);
      await recordDriveItem(assembly.id, intent, slot);
      let made;
      try {
        made = await api.createFolder({
          name,
          parentId: folderId,
          appProperties: {
            [PROPERTY_ASSEMBLY]: assembly.id,
            [PROPERTY_SLOT]: slot,
          },
        });
      } catch (error) {
        // Refused: certainly not made. Otherwise the intent stays.
        if (error instanceof DriveError && !error.transient) {
          await forgetDriveItems(assembly.id, [intent]);
        }
        throw error;
      }
      await recordDriveItem(assembly.id, made.id, slot);
      await forgetDriveItems(assembly.id, [intent]);
      return made.id;
    };
    convocationFolderId = await ensure(
      "convocation",
      convocationFolderName(assembly.type),
      isConvocationFolderName,
    );
    documentationFolderId = await ensure(
      "documentation",
      DOCUMENTATION_FOLDER_NAME,
      isDocumentationFolderName,
    );
  } catch (error) {
    driveRefusal(error);
  }

  try {
    await db.transaction(async (tx) => {
      const [previous] = await tx
        .select()
        .from(driveAssemblies)
        .where(eq(driveAssemblies.assemblyId, assembly.id))
        .for("update");
      assertBindingRead(previous, input.boundAt);
      await assertFolderFree(tx, assembly.id, folderId);
      if (previous && previous.rootFolderId !== folderId) {
        await tx
          .delete(driveFolders)
          .where(eq(driveFolders.assemblyId, assembly.id));
      }
      const values = {
        rootFolderId: folderId,
        rootFolderName: rootFolderName!,
        convocationFolderId: convocationFolderId!,
        documentationFolderId: documentationFolderId!,
        boundByUserId: actor.user.id,
        boundAt: new Date(),
      };
      if (previous) {
        await tx
          .update(driveAssemblies)
          .set({
            ...values,
            ...(previous.rootFolderId !== folderId
              ? {
                  // Another folder starts never synced. Whether the copy
                  // wrote there before (bound to it once) is
                  // drive_written_roots' to say, never these columns'.
                  syncedAt: null,
                  syncedThrough: null,
                  lastAttemptAt: null,
                  lastSummary: null,
                  lastError: null,
                  failures: 0,
                  failingSince: null,
                }
              : {}),
          })
          .where(eq(driveAssemblies.assemblyId, assembly.id));
      } else {
        await tx
          .insert(driveAssemblies)
          .values({ assemblyId: assembly.id, ...values });
      }
      await recordAudit(tx, {
        actor,
        event,
        action: AUDIT_ACTIONS.DRIVE_BIND,
        targetType: "assembly",
        targetId: assembly.id,
        assemblyId: assembly.id,
        before: previous ? { folderId: previous.rootFolderId } : null,
        after: { folderId },
        recordUnchanged: true,
      });
    });
  } catch (error) {
    // Another assembly bound the same folder meanwhile: the unique index
    // answers what the check above could not see yet, read once the
    // transaction is gone to name the assembly that holds it.
    if (errorSummary(error).constraint === DRIVE_ROOT_FOLDER_UNIQUE) {
      const holder = (await folderBindings(db, folderId)).find(
        (row) =>
          row.rootFolderId === folderId && row.assemblyId !== assembly.id,
      );
      await failFolderBound(db, holder?.assemblyId ?? null);
    }
    throw error;
  }
  return loadAssemblyDrive(assembly.id);
}

/** The unique index on `drive_assemblies.root_folder_id` (migration 0068). */
const DRIVE_ROOT_FOLDER_UNIQUE = "drive_assemblies_root_folder_unique";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** 422 `drive_folder_not_assembly`, `data.kind` saying why. */
function failNotAssembly(kind: DriveFolderRefusal): never {
  fail(422, "Esa carpeta no es la de una asamblea", {
    reason: DRIVE_FOLDER_NOT_ASSEMBLY_REASON,
    kind,
  });
}

/**
 * 409 `drive_folder_bound`, naming the assembly bound to the folder
 * (`data.holder`: its number and type) while it is still there: «Dejar de
 * copiar» on that assembly is the way to use the folder here, and the
 * managers would otherwise have to open every assembly to find it.
 */
async function failFolderBound(
  reader: typeof db | Tx,
  holderId: string | null,
): Promise<never> {
  const [holder] = holderId
    ? await reader
        .select({ number: assemblies.number, type: assemblies.type })
        .from(assemblies)
        .where(eq(assemblies.id, holderId))
    : [];
  fail(409, "Esa carpeta ya es la de otra asamblea", {
    reason: DRIVE_FOLDER_BOUND_REASON,
    ...(holder ? { holder: { number: holder.number, type: holder.type } } : {}),
  });
}

/** The bindings that name the folder as their root, «01» or «02». */
function folderBindings(reader: typeof db | Tx, folderId: string) {
  return reader
    .select({
      assemblyId: driveAssemblies.assemblyId,
      rootFolderId: driveAssemblies.rootFolderId,
      convocationFolderId: driveAssemblies.convocationFolderId,
      documentationFolderId: driveAssemblies.documentationFolderId,
    })
    .from(driveAssemblies)
    .where(
      or(
        eq(driveAssemblies.rootFolderId, folderId),
        eq(driveAssemblies.convocationFolderId, folderId),
        eq(driveAssemblies.documentationFolderId, folderId),
      ),
    );
}

/**
 * What the database knows of the folder, with no call to Google: one inside
 * an assembly's tree is refused (422 `drive_folder_not_assembly`, kind
 * `inner_folder`): a bound assembly's «01» or «02», or a folder a copy
 * writes into (`drive_folders`: an item's, a document's amendments', a
 * «Retirados», and the «N. Título.» a person made and the sync adopted,
 * which carries no marks for assemblyFolderRefusal to see), the caller's
 * own included. One another assembly is bound to answers 409
 * `drive_folder_bound`.
 */
async function assertFolderFree(
  reader: typeof db | Tx,
  assemblyId: string,
  folderId: string,
): Promise<void> {
  const bindings = await folderBindings(reader, folderId);
  const written = await reader
    .select({ folderId: driveFolders.folderId })
    .from(driveFolders)
    .where(eq(driveFolders.folderId, folderId))
    .limit(1);
  if (
    written.length > 0 ||
    bindings.some(
      (row) =>
        row.convocationFolderId === folderId ||
        row.documentationFolderId === folderId,
    )
  ) {
    failNotAssembly("inner_folder");
  }
  const holder = bindings.find(
    (row) => row.rootFolderId === folderId && row.assemblyId !== assemblyId,
  );
  if (holder) await failFolderBound(reader, holder.assemblyId);
}

/**
 * «Crear la carpeta»: the assembly's own folder in the drive, inside its
 * type's folder at the top («01. AGO»…), is found (number and type match,
 * whatever the day or the acronym a person wrote) or made under `name`,
 * then bound as a pasted one would be. Refused: no type folder (422
 * `drive_type_folder_missing`), two folders of the assembly (409
 * `drive_folder_ambiguous`, `data.names`), a make asked for lately with no
 * answer yet (409 `drive_folder_pending`), a name that does not say which
 * assembly it is (422 `drive_folder_name_invalid`), and bindFolder's
 * refusals of the folder found (409 `drive_folder_bound` when another
 * assembly is bound to it, as an old mis-binding may be; 422
 * `drive_folder_not_assembly`). Audit
 * `drive.folder_create` when made, then `drive.bind`.
 */
export async function createAssemblyDriveFolder(
  actor: Actor,
  assembly: { id: string; type: string; number: number },
  input: { name: string; boundAt: string | null },
  event: H3Event,
): Promise<{ drive: AssemblyDriveDto; created: boolean }> {
  const config = requireConfig();
  const name = cleanDriveFolderName(input.name);
  if (!isDriveAssemblyFolderName(name, assembly)) {
    fail(422, "El nombre no dice qué asamblea es", {
      reason: DRIVE_FOLDER_NAME_INVALID_REASON,
    });
  }
  assertBindingRead(await loadBinding(assembly.id), input.boundAt);
  const api = apiFactory(config);
  const intent = intentKey("folder", DRIVE_ROOT_SLOT);
  // What is no longer read by id goes: the sync never reads these rows.
  await db
    .delete(driveItems)
    .where(
      and(
        eq(driveItems.assemblyId, assembly.id),
        eq(driveItems.slot, DRIVE_ROOT_SLOT),
        sql`${driveItems.touchedAt} <= now() - make_interval(mins => ${DRIVE_ITEM_FRESH_MINUTES})`,
      ),
    );
  let found: DriveRootResult;
  try {
    found = await findOrMakeAssemblyFolder({
      api,
      sharedDriveId: config.sharedDriveId,
      assembly,
      name,
      store: {
        madeIds: async () =>
          (
            await db
              .select({ fileId: driveItems.fileId })
              .from(driveItems)
              .where(
                and(
                  eq(driveItems.assemblyId, assembly.id),
                  eq(driveItems.slot, DRIVE_ROOT_SLOT),
                  notLike(driveItems.fileId, `${DRIVE_INTENT_PREFIX}%`),
                  sql`${driveItems.touchedAt} > now() - make_interval(mins => ${DRIVE_ITEM_FRESH_MINUTES})`,
                ),
              )
          ).map((row) => row.fileId),
        // One statement: a fresh intent (no answer yet, or another request
        // making it now) is left alone, and nothing comes back.
        claim: async () =>
          (
            await db
              .insert(driveItems)
              .values({
                assemblyId: assembly.id,
                fileId: intent,
                slot: DRIVE_ROOT_SLOT,
              })
              .onConflictDoUpdate({
                target: [driveItems.assemblyId, driveItems.fileId],
                set: { slot: DRIVE_ROOT_SLOT, touchedAt: sql`now()` },
                setWhere: sql`${driveItems.touchedAt} <= now() - make_interval(mins => ${DRIVE_ITEM_FRESH_MINUTES})`,
              })
              .returning({ fileId: driveItems.fileId })
          ).length > 0,
        made: (folderId) =>
          recordDriveItem(assembly.id, folderId, DRIVE_ROOT_SLOT),
        settle: () => forgetDriveItems(assembly.id, [intent]),
      },
    });
  } catch (error) {
    driveRefusal(error);
  }
  if (found!.kind === "no_type_folder") {
    fail(
      422,
      `La unidad no tiene una carpeta «${DRIVE_TYPE_FOLDER_NAMES[assembly.type as AssemblyType] ?? assembly.type}»`,
      { reason: DRIVE_TYPE_FOLDER_MISSING_REASON },
    );
  }
  if (found!.kind === "pending") {
    fail(409, "Se pidió crear la carpeta hace un momento y aún no consta", {
      reason: DRIVE_FOLDER_PENDING_REASON,
    });
  }
  if (found!.kind === "ambiguous") {
    fail(409, "Hay más de una carpeta de esta asamblea en Drive", {
      reason: DRIVE_FOLDER_AMBIGUOUS_REASON,
      names: found!.names,
    });
  }
  const folder = found! as Extract<
    DriveRootResult,
    { kind: "found" } | { kind: "made" }
  >;
  if (folder.kind === "made") {
    await recordAudit(db, {
      actor,
      event,
      action: AUDIT_ACTIONS.DRIVE_FOLDER_CREATE,
      targetType: "assembly",
      targetId: assembly.id,
      assemblyId: assembly.id,
      before: null,
      after: { folderId: folder.folderId, name: folder.name },
    });
  }
  const drive = await bindFolder(
    actor,
    assembly,
    { config, api, folderId: folder.folderId, boundAt: input.boundAt },
    event,
  );
  return { drive, created: folder.kind === "made" };
}

/**
 * Unbinds the assembly: the copy stops. What it put in Drive stays there.
 * Audit `drive.unbind`.
 */
export async function unbindAssemblyDrive(
  actor: Actor,
  assemblyId: string,
  input: { boundAt: string | null },
  event: H3Event,
): Promise<AssemblyDriveDto> {
  await db.transaction(async (tx) => {
    const [stored] = await tx
      .select({ boundAt: driveAssemblies.boundAt })
      .from(driveAssemblies)
      .where(eq(driveAssemblies.assemblyId, assemblyId))
      .for("update");
    assertBindingRead(stored, input.boundAt);
    const [previous] = await tx
      .delete(driveAssemblies)
      .where(eq(driveAssemblies.assemblyId, assemblyId))
      .returning({ folderId: driveAssemblies.rootFolderId });
    await tx
      .delete(driveFolders)
      .where(eq(driveFolders.assemblyId, assemblyId));
    // drive_items stay: bound again at once, the next sync still reads by id
    // what the last one wrote. They go by themselves (ourItems).
    if (!previous) return;
    await recordAudit(tx, {
      actor,
      event,
      action: AUDIT_ACTIONS.DRIVE_UNBIND,
      targetType: "assembly",
      targetId: assemblyId,
      assemblyId,
      before: { folderId: previous.folderId },
      after: null,
    });
  });
  return loadAssemblyDrive(assemblyId);
}

export async function previewAssemblyDrive(
  assemblyId: string,
): Promise<AssemblyDrivePreviewDto> {
  requireConfig();
  let outcome: DriveSyncOutcome;
  try {
    outcome = await runDriveSync(assemblyId, { dryRun: true });
  } catch (error) {
    driveRefusal(error);
  }
  if (outcome!.status === "unconfigured") requireConfig();
  if (outcome!.status === "unbound" || outcome!.status === "hidden") {
    return { status: outcome!.status, operations: [] };
  }
  return {
    status: "ready",
    operations: outcome!.status === "done" ? outcome!.result.operations : [],
  };
}
