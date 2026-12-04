import { readFile } from "node:fs/promises";
import { and, eq, notInArray, sql } from "drizzle-orm";
import type { H3Event } from "h3";
import { db } from "../../db";
import { driveAssemblies, driveFolders, events } from "../../db/schema";
import {
  DRIVE_FOLDER_NOT_FOUND_REASON,
  DRIVE_FOLDER_OUTSIDE_REASON,
  DRIVE_UNAVAILABLE_REASON,
  DRIVE_UNCONFIGURED_REASON,
} from "../../../shared/constants/errorReasons";
import { AUDIT_ACTIONS } from "../../../shared/constants/activity";
import type {
  AssemblyDriveDto,
  AssemblyDrivePreviewDto,
} from "../../../shared/types/api";
import { fail } from "../core/http";
import { logInfo } from "../core/logger";
import type { Actor } from "../domain/actor";
import { recordAudit } from "../domain/audit";
import { createTranslator } from "../export/labels";
import {
  availablePackageEntries,
  planCurrentPackage,
  sourcePath,
} from "../export/package/build";
import { requestPackage } from "../export/package/service";
import { readDriveConfig, type DriveConfig } from "./config";
import { driveFolderUrl, parseDriveFolderId } from "./link";
import {
  DRIVE_FOLDER_MIME,
  DriveError,
  DriveRestClient,
  type DriveApi,
  type DriveErrorCode,
} from "./client";
import {
  convocationFolderName,
  DOCUMENTATION_FOLDER_NAME,
  isConvocationFolderName,
  isDocumentationFolderName,
  planDrive,
} from "./plan";
import {
  assertBoundFolders,
  driveSummaryChanged,
  DriveSyncAborted,
  PROPERTY_ASSEMBLY,
  PROPERTY_SLOT,
  syncDrive,
  type DriveFolderStore,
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
 * The folders found or made for an assembly bound to `rootFolderId`. A save
 * after the assembly was unbound, or bound elsewhere, stops the sync
 * instead of leaving rows behind.
 */
function folderStore(
  assemblyId: string,
  rootFolderId: string,
): DriveFolderStore {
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
  };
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
  /** Pieces still to render: the package's build was asked for. */
  | { status: "waiting" }
  | { status: "done"; result: DriveSyncResult };

/**
 * One sync of an assembly (or, with `dryRun`, what it would do). Writes
 * nothing to Drive unless this server is configured, the assembly bound and
 * public, and every rendered piece on disk: while one is missing it asks
 * the package's build for it and answers `waiting`.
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
    }
    throw error;
  }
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
  const planned = await planCurrentPackage(assemblyId, "es", DRIVE_PACKAGE);
  if (!planned) return { status: "hidden" };
  const { source, plan } = planned;
  const available = await availablePackageEntries(assemblyId, plan.entries);
  if (!available && !dryRun) {
    await requestPackage(assemblyId, "es", DRIVE_PACKAGE);
    return { status: "waiting" };
  }

  const api = apiFactory(config);
  await assertBoundFolders(api, config.sharedDriveId, [
    binding.rootFolderId,
    binding.convocationFolderId,
    binding.documentationFolderId,
  ]);
  const result = await syncDrive({
    assemblyId,
    convocationFolderId: binding.convocationFolderId,
    documentationFolderId: binding.documentationFolderId,
    plan: planDrive(source, plan, createTranslator("es")),
    api,
    store: folderStore(assemblyId, binding.rootFolderId),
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
  const complete = !result.operations.some((op) => op.kind === "missing");
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(driveAssemblies)
      .set({
        syncedAt: readAt,
        lastAttemptAt: new Date(),
        ...(complete
          ? {
              syncedThrough: through ? sql`${through}::timestamptz` : null,
            }
          : {}),
        lastSummary: result.summary,
        lastError: null,
        failures: 0,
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
  logInfo("drive.sync", { assemblyId, ...result.summary });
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

/** A sync that failed: its code and one more failure in a row. */
export async function recordDriveFailure(
  assemblyId: string,
  code: DriveErrorCode | "error",
): Promise<void> {
  await db
    .update(driveAssemblies)
    .set({
      lastAttemptAt: new Date(),
      lastError: code,
      failures: sql`${driveAssemblies.failures} + 1`,
    })
    .where(eq(driveAssemblies.assemblyId, assemblyId));
}

// Endpoints ---------------------------------------------------------------------

export async function loadAssemblyDrive(
  assemblyId: string,
): Promise<AssemblyDriveDto> {
  const binding = await loadBinding(assemblyId);
  return {
    configured: readDriveConfig() !== null,
    bound: binding !== null,
    folderUrl: binding ? driveFolderUrl(binding.rootFolderId) : null,
    boundAt: binding?.boundAt.toISOString() ?? null,
    syncedAt: binding?.syncedAt?.toISOString() ?? null,
    lastAttemptAt: binding?.lastAttemptAt?.toISOString() ?? null,
    lastError: binding?.lastError ?? null,
    failures: binding?.failures ?? 0,
    summary: binding?.lastSummary ?? null,
  };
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
 * there and in the configured drive. Its «01. Convocatoria(s)» and «02.
 * Documentación» are found by name or made. Binding another folder forgets
 * the folders found under the old one. Audit `drive.bind`; a sync follows.
 */
export async function bindAssemblyDrive(
  actor: Actor,
  assembly: { id: string; type: string },
  folderInput: string,
  event: H3Event,
): Promise<AssemblyDriveDto> {
  const config = requireConfig();
  const folderId = parseDriveFolderId(folderInput);
  if (!folderId) {
    fail(422, "No es un enlace a una carpeta de Drive", {
      reason: DRIVE_FOLDER_NOT_FOUND_REASON,
    });
  }
  const api = apiFactory(config);
  let convocationFolderId: string;
  let documentationFolderId: string;
  try {
    const root = await api.getFile(folderId!);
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
    const children = (await api.listChildren(folderId!)).filter(
      (file) => file.mimeType === DRIVE_FOLDER_MIME,
    );
    const ensure = async (
      slot: string,
      name: string,
      matches: (name: string) => boolean,
    ) =>
      children.find((file) => matches(file.name))?.id ??
      (
        await api.createFolder({
          name,
          parentId: folderId!,
          appProperties: {
            [PROPERTY_ASSEMBLY]: assembly.id,
            [PROPERTY_SLOT]: slot,
          },
        })
      ).id;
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

  await db.transaction(async (tx) => {
    const [previous] = await tx
      .select()
      .from(driveAssemblies)
      .where(eq(driveAssemblies.assemblyId, assembly.id))
      .for("update");
    if (previous && previous.rootFolderId !== folderId) {
      await tx
        .delete(driveFolders)
        .where(eq(driveFolders.assemblyId, assembly.id));
    }
    const values = {
      rootFolderId: folderId!,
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
                syncedAt: null,
                syncedThrough: null,
                lastSummary: null,
                lastError: null,
                failures: 0,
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
  return loadAssemblyDrive(assembly.id);
}

/**
 * Unbinds the assembly: the copy stops. What it put in Drive stays there.
 * Audit `drive.unbind`.
 */
export async function unbindAssemblyDrive(
  actor: Actor,
  assemblyId: string,
  event: H3Event,
): Promise<AssemblyDriveDto> {
  await db.transaction(async (tx) => {
    const [previous] = await tx
      .delete(driveAssemblies)
      .where(eq(driveAssemblies.assemblyId, assemblyId))
      .returning({ folderId: driveAssemblies.rootFolderId });
    await tx
      .delete(driveFolders)
      .where(eq(driveFolders.assemblyId, assemblyId));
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
