import { sql } from "drizzle-orm";
import type { Job, PgBoss } from "pg-boss";
import { z } from "zod/v4";
import { db } from "../../db";
import { ASSEMBLY_TIME_ZONE } from "../../../shared/utils/calendar";
import type { LiveMessage } from "../domain/events";
import { logError, logInfo, logWarn } from "../core/logger";
import { errorSummary } from "../errors";
import {
  JOB_HEARTBEAT_SECONDS,
  NOTIFIED_WORK_OPTIONS,
  createNotifiedQueue,
  getAppJobs,
} from "../export/queue";
import { PREBUILD_DELAY_MS } from "../export/package/prebuild";
import { readDriveConfig } from "./config";
import { DriveError } from "./client";
import { DriveSyncAborted, DriveSyncInterrupted } from "./sync";
import {
  DRIVE_COPY_WRITTEN,
  DRIVE_IGNORED_ENTITIES,
  recordDriveFailure,
  runDriveSync,
} from "./service";

/**
 * When the copy in Drive runs: one pg-boss job per assembly, on the export
 * queue's instance.
 *
 * - A committed change of a bound assembly (the live hub) queues it once
 *   the assembly has been quiet for a while, longer than the package waits
 *   before it builds ahead (PREBUILD_DELAY_MS): a burst of changes is one
 *   sync, and it finds the pieces they changed being rendered by that
 *   build instead of asking for another. A session that never pauses that
 *   long is left to the hourly check.
 * - A person's request («Sincronizar ahora», a bind, «Crear la carpeta»)
 *   runs it now (requestDriveSyncNow): a job queued for later is brought
 *   forward, never dropped.
 * - Every hour a check queues the assemblies whose copy may be behind: a
 *   change since the last sync that finished (the events table, so a
 *   restart or a lost notice loses nothing), a failure, something asked of
 *   Drive without an answer (a deferred item), the agenda turned final by
 *   its date (no event says so), never synced (a draft only once it was
 *   copied before: back in draft, its copy is retired).
 * - While the package still renders pieces the job copies what is there
 *   and comes back by itself, carrying its count of waits onto a job
 *   already queued; a piece the package failed to render is recorded as
 *   `package`, and asked for again with the hourly check. It never comes
 *   back by itself for a deferred item: the hourly check does.
 *
 * `stately` with the assembly as singletonKey: one sync per assembly
 * running and one waiting, which reads the latest state when it starts.
 * A plain `send` while one is waiting is dropped (pg-boss answers null).
 */

export const DRIVE_SYNC_QUEUE = "drive-sync";
export const DRIVE_RECONCILE_QUEUE = "drive-sync-reconcile";
/** Every hour, at minute 17. */
export const DRIVE_RECONCILE_CRON = "17 * * * *";
/**
 * The quiet spell after the last change before the sync is queued: a
 * minute past the package's own (PREBUILD_DELAY_MS), so its build ahead
 * has been queued by then.
 */
export const DRIVE_SYNC_QUIET_MS = PREBUILD_DELAY_MS + 60_000;
/** How soon a job waiting for the package looks again, and how often. */
const PACKAGE_WAIT_SECONDS = 90;
/** Waits on one plan (the same fingerprint) before it is a failure. */
export const PACKAGE_WAITS_MAX = 40;

const driveSyncJobSchema = z.object({
  assemblyId: z.string().min(1),
  /** Times it came back waiting for the package on the same plan. */
  waits: z.number().int().min(0).default(0),
  /** The folder bound when those waits began: another binding counts anew. */
  rootFolderId: z.string().min(1).optional(),
  /** The plan the last wait was for: a wait on another is not counted. */
  fingerprint: z.string().min(1).optional(),
});
type DriveSyncJobData = z.infer<typeof driveSyncJobSchema>;

/**
 * Queues a sync of the assembly. Never throws: a sync that could not be
 * queued comes with the hourly check (logged). A job of the assembly
 * already queued (stately: pg-boss answers null) runs instead and keeps its
 * start time; with `carry` (the job's own wait for the package) it takes
 * this one's data, so the count of waits survives the collision.
 */
export async function enqueueDriveSync(
  assemblyId: string,
  options: {
    delaySeconds?: number;
    waits?: number;
    rootFolderId?: string;
    fingerprint?: string;
    carry?: boolean;
    boss?: PgBoss;
  } = {},
): Promise<void> {
  if (!readDriveConfig()) return;
  try {
    const boss = options.boss ?? (await getAppJobs());
    const data = {
      assemblyId,
      waits: options.waits ?? 0,
      ...(options.rootFolderId ? { rootFolderId: options.rootFolderId } : {}),
      ...(options.fingerprint ? { fingerprint: options.fingerprint } : {}),
    } satisfies DriveSyncJobData;
    const id = await boss.send(DRIVE_SYNC_QUEUE, data, {
      singletonKey: assemblyId,
      startAfter: options.delaySeconds ?? 0,
    });
    // No startAfter: the queued job keeps when it runs.
    if (!id && options.carry) {
      await boss.update(DRIVE_SYNC_QUEUE, data, { singletonKey: assemblyId });
    }
  } catch (error) {
    logError("drive.queue", errorSummary(error), { action: "enqueue" });
  }
}

/**
 * A person's request for a sync now («Sincronizar ahora», a bind, «Crear la
 * carpeta»): pg-boss's `upsert` on the assembly's singletonKey with
 * `startAfter: 0` (12.38 or later honours a 0 there; `send` drops it). A job
 * already queued for later (a wait for the package, a retry's backoff) is
 * brought forward and reset, never dropped: no waits, no binding or plan
 * carried, since the job reads the latest state and a folder from before a
 * rebind must not travel on. One running gets a second queued behind it
 * (stately: one created, one active). False when nothing could be queued
 * (logged), or without the configuration.
 */
export async function requestDriveSyncNow(
  assemblyId: string,
  options: { boss?: PgBoss } = {},
): Promise<boolean> {
  if (!readDriveConfig()) return false;
  try {
    const boss = options.boss ?? (await getAppJobs());
    const result = await boss.upsert(
      DRIVE_SYNC_QUEUE,
      { assemblyId, waits: 0 } satisfies DriveSyncJobData,
      { singletonKey: assemblyId, startAfter: 0 },
    );
    return result.inserted + result.updated > 0;
  } catch (error) {
    logError("drive.queue", errorSummary(error), { action: "request" });
    return false;
  }
}

// Live trigger --------------------------------------------------------------------

const ignored = new Set<string>(DRIVE_IGNORED_ENTITIES);
const pending = new Map<string, ReturnType<typeof setTimeout>>();
/**
 * A committed change: the assembly's sync is queued once it has been quiet
 * for DRIVE_SYNC_QUIET_MS. Every change starts the wait again, as the
 * package's build ahead does, so this never queues before that build and
 * never asks for the same pieces itself (one query per burst, not per
 * event).
 */
export function onDriveLiveMessage(message: LiveMessage): void {
  if (ignored.has(message.entityType) || message.type === "live_changed") {
    return;
  }
  clearTimeout(pending.get(message.assemblyId));
  const timer = setTimeout(() => {
    pending.delete(message.assemblyId);
    void kick(message.assemblyId).catch((error) =>
      logError("drive.queue", errorSummary(error), { action: "kick" }),
    );
  }, DRIVE_SYNC_QUIET_MS);
  timer.unref?.();
  pending.set(message.assemblyId, timer);
}

async function kick(assemblyId: string): Promise<void> {
  const rows = await db.execute<{ bound: boolean }>(
    sql`select exists (select 1 from drive_assemblies where assembly_id = ${assemblyId}) as bound`,
  );
  if (!rows.rows[0]?.bound) return;
  await enqueueDriveSync(assemblyId);
}

/** Aborts at shutdown: a sync running stops before its next write. */
let stopping = new AbortController();

/** At shutdown: no more syncs are queued, and the one running stops. */
export function stopDriveKicks(): void {
  stopping.abort();
  for (const timer of pending.values()) clearTimeout(timer);
  pending.clear();
}

// Hourly check --------------------------------------------------------------------

/**
 * The bound assemblies whose copy may be behind. A draft the copy never
 * wrote for in its folder (DRIVE_COPY_WRITTEN) has nothing in Drive to
 * copy or retire: convening it emits the event that queues its first sync.
 * One written for before (a sync ran or failed, or one began writing, also
 * before the same folder was bound again) is behind until its copy is
 * retired (its events after syncedThrough), never only for having no
 * syncedAt, which a retraction leaves as it was.
 */
export async function assembliesBehind(): Promise<string[]> {
  const ignoredList = sql.join(
    DRIVE_IGNORED_ENTITIES.map((entity) => sql`${entity}`),
    sql`, `,
  );
  const rows = await db.execute<{ assembly_id: string }>(sql`
    select d.assembly_id
    from drive_assemblies d
    join assemblies a on a.id = d.assembly_id
    where not (a.status = 'draft' and not ${DRIVE_COPY_WRITTEN})
    and (
      (d.synced_at is null and a.status <> 'draft')
      or d.failures > 0
      or exists (
        select 1 from events e
        where e.assembly_id = d.assembly_id
          and e.entity_type not in (${ignoredList})
          and e.created_at > coalesce(d.synced_through, '-infinity'::timestamptz)
      )
      or exists (
        -- Something asked of Drive without an answer: a sync deferred it.
        select 1 from drive_items i
        where i.assembly_id = d.assembly_id
          and i.file_id like 'intent:%'
          -- The assembly's own folder is not the sync's (root.ts).
          and i.slot <> 'root'
      )
      or exists (
        select 1 from assembly_milestones m
        where m.assembly_id = d.assembly_id
          and m.key = 'agenda_final'
          and m.at <= now()
          and m.at > d.synced_at
      )
    )
  `);
  return rows.rows.map((row) => row.assembly_id);
}

// Worker ----------------------------------------------------------------------------

/** Exported for tests. */
export async function processDriveSyncJob(
  boss: PgBoss,
  data: DriveSyncJobData,
): Promise<void> {
  let outcome;
  try {
    outcome = await runDriveSync(data.assemblyId, { signal: stopping.signal });
  } catch (error) {
    if (error instanceof DriveSyncAborted) {
      // Unbound, or bound elsewhere, while it ran: the new binding queues
      // its own sync.
      logInfo("drive.sync", { assemblyId: data.assemblyId, aborted: true });
      return;
    }
    if (error instanceof DriveSyncInterrupted) {
      // Thrown, so pg-boss retries it in the next process.
      logInfo("drive.sync", { assemblyId: data.assemblyId, interrupted: true });
      throw error;
    }
    // runDriveSync recorded the failure on the binding it ran for.
    if (error instanceof DriveError) {
      logWarn("drive.sync", {
        assemblyId: data.assemblyId,
        code: error.code,
        status: error.status,
      });
      // Google's limits and outages are tried again by pg-boss; a refusal
      // (credentials, a folder gone) waits for the hourly check.
      if (error.transient) throw error;
      return;
    }
    throw error;
  }
  if (outcome.status === "done" && outcome.result.deferred.length > 0) {
    // Something a sync before may have made without an answer: the hourly
    // check comes back for it (its intent, and syncedThrough left behind).
    // Never a job queued for later here, which would swallow every change
    // queued meanwhile (stately).
    logInfo("drive.sync", {
      assemblyId: data.assemblyId,
      deferred: outcome.result.deferred.length,
    });
    return;
  }
  if (outcome.status === "waiting") {
    // Bound elsewhere since the waits began: the new binding counts anew.
    const waits = data.rootFolderId === outcome.rootFolderId ? data.waits : 0;
    // Another plan than the last wait's: the changes are still coming and
    // the build renders their pieces, so it is not one more wait.
    const samePlan = data.fingerprint === outcome.fingerprint;
    if (samePlan && waits >= PACKAGE_WAITS_MAX) {
      await recordDriveFailure(
        data.assemblyId,
        outcome.rootFolderId,
        "package",
      );
      logWarn("drive.sync", {
        assemblyId: data.assemblyId,
        reason: "package never ready",
      });
      return;
    }
    // A job already queued (a change, the hourly check, a request) runs
    // when it was due, with this count of waits.
    await enqueueDriveSync(data.assemblyId, {
      boss,
      delaySeconds: PACKAGE_WAIT_SECONDS,
      waits: samePlan ? waits + 1 : waits,
      rootFolderId: outcome.rootFolderId,
      fingerprint: outcome.fingerprint,
      carry: true,
    });
  }
}

/**
 * Creates the queues (idempotent), schedules the hourly check and starts
 * both workers. Without the configuration nothing is scheduled, and a
 * schedule left from before is taken away.
 */
export async function startDriveSync(boss: PgBoss): Promise<void> {
  stopping = new AbortController();
  // Notified: a sync asked for starts at once; one queued for later (a
  // wait for the package, a retry) within 2 s of its time
  // (NOTIFIED_WORK_OPTIONS).
  await createNotifiedQueue(boss, DRIVE_SYNC_QUEUE, {
    policy: "stately",
    retryLimit: 3,
    retryDelay: 120,
    retryBackoff: true,
    // The first copy of a large assembly uploads hundreds of files.
    expireInSeconds: 3600,
    heartbeatSeconds: JOB_HEARTBEAT_SECONDS,
    deleteAfterSeconds: 7 * 24 * 3600,
  });
  await boss.createQueue(DRIVE_RECONCILE_QUEUE, {
    retryLimit: 1,
    retryDelay: 300,
    expireInSeconds: 600,
    deleteAfterSeconds: 7 * 24 * 3600,
  });
  if (!readDriveConfig()) {
    await boss.unschedule(DRIVE_RECONCILE_QUEUE);
    logInfo("drive.queue", { message: "not configured" });
    return;
  }
  await boss.schedule(DRIVE_RECONCILE_QUEUE, DRIVE_RECONCILE_CRON, null, {
    tz: ASSEMBLY_TIME_ZONE,
    missed: "once",
  });
  await boss.work<unknown>(
    DRIVE_SYNC_QUEUE,
    { batchSize: 1, ...NOTIFIED_WORK_OPTIONS },
    async (jobs: Job<unknown>[]) => {
      for (const job of jobs) {
        const parsed = driveSyncJobSchema.safeParse(job.data);
        if (!parsed.success) {
          logWarn("drive.sync", { reason: "invalid job", jobId: job.id });
          continue;
        }
        await processDriveSyncJob(boss, parsed.data);
      }
    },
  );
  await boss.work<unknown>(
    DRIVE_RECONCILE_QUEUE,
    { batchSize: 1, pollingIntervalSeconds: 60 },
    async () => {
      const behind = await assembliesBehind();
      for (const assemblyId of behind) {
        await enqueueDriveSync(assemblyId, { boss });
      }
      if (behind.length > 0) {
        logInfo("drive.reconcile", { queued: behind.length });
      }
    },
  );
  logInfo("drive.queue", { message: "worker started" });
}
