import { PgBoss, type WipData } from "pg-boss";
import { z } from "zod/v4";
import { databaseUrl } from "../core/env";
import { logError } from "../core/logger";
import {
  EXPORT_LOCALES,
  EXPORT_VARIANTS,
  type ExportVariant,
} from "../../../shared/constants/export";

/*
 * The app's one pg-boss instance, "app jobs" (ARQ-41): it was the export
 * queue's and kept that home, but every queue and schedule of the app runs
 * on it (see APP_JOBS_MAX_CONNECTIONS). server/plugins/jobs.ts starts it at
 * boot and registers every area's workers through onAppJobsStart.
 */
let boss: PgBoss | null = null;
let starting: Promise<PgBoss> | null = null;

type ExportQueueStarter = (instance: PgBoss) => Promise<void>;
const starters: { name: string; start: ExportQueueStarter }[] = [];

/**
 * Runs `start` (registering workers) on the instance whoever starts it: the
 * jobs plugin's boot start (server/plugins/jobs.ts), or, when that gave up, the first request that
 * starts the instance later. Registered before the instance exists, it runs
 * inside the start, before any caller gets the instance; registered after,
 * it runs at once. A starter that fails is logged and the others still run:
 * the instance stays up, and /api/health calls it stalled.
 */
export function onAppJobsStart(name: string, start: ExportQueueStarter): void {
  starters.push({ name, start });
  if (boss) void runStarter(boss, { name, start });
}

async function runStarter(
  instance: PgBoss,
  starter: { name: string; start: ExportQueueStarter },
): Promise<void> {
  try {
    await starter.start(instance);
  } catch (error) {
    logError("export.queue", error, { action: "start", starter: starter.name });
  }
}

/** Attempts after the first one. Deterministic failures are never retried. */
export const EXPORT_RETRY_LIMIT = 2;

/**
 * Start attempts at boot. After a host reboot the app can come up before the
 * shared PostgreSQL accepts connections; pg-boss waits 1, 2, 4... up to 30 s
 * between attempts, so 20 cover about 7 minutes instead of giving up at once
 * and leaving the workers unregistered until the next restart.
 */
export const APP_JOBS_BOOT_ATTEMPTS = 20;

/**
 * Connections of the instance's own pool. It is the app's only pg-boss
 * instance: besides the exports it runs the package, the pages of a text,
 * the account and room photos, the images' clean-up, the Drive copy, the
 * Intranet's daily jobs and the daily email summaries, each worker one job
 * at a time; the shared cluster's budget is small (DEPLOYMENT.md). LISTEN
 * holds one more (useListenNotify).
 */
const APP_JOBS_MAX_CONNECTIONS = 3;

type QueueOptions = NonNullable<Parameters<PgBoss["createQueue"]>[1]>;

/**
 * Creates a queue whose jobs someone waits for (an export, the package, the
 * room's images, a Drive sync): its `send`, `update` and `upsert` NOTIFY the
 * instance (useListenNotify), whose workers fetch at once instead of at
 * their next poll. Their `work()` takes NOTIFIED_WORK_OPTIONS. createQueue
 * leaves a queue that exists as it was, so `notify` is set on it too. The
 * daily queues stay without `notify`, polled every 60 s.
 */
export async function createNotifiedQueue(
  instance: PgBoss,
  name: string,
  options: QueueOptions,
): Promise<void> {
  await instance.createQueue(name, { ...options, notify: true });
  await instance.updateQueue(name, { notify: true });
}

/**
 * The poll of every worker on a queue made with createNotifiedQueue. A
 * NOTIFY wakes each worker once, and pg-boss forgets it when the worker
 * fetches: with its default backstop (30 s while NOTIFY is on) a worker
 * sleeps 30 s after every job unless another NOTIFY came while it ran, so a
 * backlog (an `insert` of a room's photos or the avatars' backfill, exports
 * queued behind a render, the hourly check's Drive syncs) drained one job
 * per worker every 30 s. Held at the base poll, 2 s, NOTIFY only spares the
 * first job's wait.
 */
export const NOTIFIED_WORK_OPTIONS = {
  notifyPollingIntervalSeconds: 2,
} as const;

/**
 * The started app jobs instance (every queue's, not only the exports').
 * Concurrent callers share one start, so a request that
 * arrives while the boot start is still retrying waits for it instead of
 * opening a second instance.
 */
export function getAppJobs(
  options: { attempts?: number } = {},
): Promise<PgBoss> {
  if (boss) return Promise.resolve(boss);
  starting ??= startExportQueue(options.attempts ?? 1).finally(() => {
    starting = null;
  });
  return starting;
}

async function startExportQueue(attempts: number): Promise<PgBoss> {
  const connectionString = databaseUrl();
  if (!connectionString) {
    throw new Error("DATABASE_URL is required for pg-boss queue");
  }

  const instance = new PgBoss({
    connectionString,
    schema: "pgboss",
    max: APP_JOBS_MAX_CONNECTIONS,
    // A job queued on an idle queue (createNotifiedQueue) starts at once,
    // not up to 2 s later; the workers still poll every 2 s
    // (NOTIFIED_WORK_OPTIONS), with the listener down too.
    useListenNotify: true,
  });
  // A failed fetch (PostgreSQL restarting) is emitted as "error": with no
  // listener the emit throws out of the worker's loop and that worker stops
  // for good while the process lives on. Listened to, the worker logs it and
  // polls again.
  instance.on("error", (error) => logError("export.queue", error));

  await instance.start({ attempts });

  try {
    await createExportQueues(instance);
  } catch (error) {
    // Never left running untracked: its pool, LISTEN connection and timers
    // would outlive it, and the next caller would start a second instance.
    await instance.stop({ graceful: false }).catch(() => undefined);
    throw error;
  }

  // The workers, before any caller gets the instance (onAppJobsStart).
  for (const starter of starters) await runStarter(instance, starter);

  boss = instance;
  return boss;
}

async function createExportQueues(instance: PgBoss): Promise<void> {
  // pg-boss >= 10 rejects send() and work() on a queue that was never created.
  // createQueue is idempotent, so running it on every boot is safe.
  for (const name of Object.values(EXPORT_QUEUE_NAMES)) {
    await createNotifiedQueue(instance, name, {
      retryLimit: EXPORT_RETRY_LIMIT,
      retryDelay: 5,
      expireInSeconds: 3600,
      deleteAfterSeconds: 7 * 24 * 3600,
    });
  }
  // One package build per assembly, language and variant running and one
  // waiting (its singletonKey): asking again while one waits adds nothing,
  // and the waiting one builds the latest state when its turn comes.
  await createNotifiedQueue(instance, PACKAGE_QUEUE_NAME, {
    policy: "stately",
    retryLimit: 1,
    retryDelay: 30,
    expireInSeconds: 3600,
    deleteAfterSeconds: 24 * 3600,
  });

  // The pages of a text the package has not rendered (documentPages.ts):
  // one job per version and layout waiting at a time, not retried (the
  // reader asks again later).
  await createNotifiedQueue(instance, DOCUMENT_PAGES_QUEUE_NAME, {
    policy: "stately",
    retryLimit: 0,
    expireInSeconds: 900,
    deleteAfterSeconds: 24 * 3600,
  });

  // A queue nobody works would keep its jobs waiting for good. Its clean-up
  // never stops the instance: a failure is logged and tried at next start.
  for (const name of RETIRED_QUEUE_NAMES) {
    try {
      await instance.deleteQueue(name);
    } catch (error) {
      logError("export.queue", error, { action: "retire", queue: name });
    }
  }
}

/** The app jobs instance if it is started, without starting it. */
export function getAppJobsInstance(): PgBoss | null {
  return boss;
}

/** Forgets the instance and the starters (tests only). */
export function resetExportQueueForTests(): void {
  boss = null;
  starting = null;
  starters.length = 0;
}

/**
 * How long an idle worker may go without a successful fetch before the
 * health check calls the queue stalled. Workers poll every 2 s, the daily
 * jobs' every 60 s.
 */
export const EXPORT_WORKER_STALL_MS = 5 * 60_000;

/**
 * Whether the app jobs instance's workers have stopped working: a required
 * queue has no worker (REQUIRED_WORKER_QUEUES: its starter failed, see
 * onAppJobsStart), or an idle worker has not fetched for `stallMs` (a
 * database that stays unreachable). A worker busy with a job is not judged:
 * a package build takes minutes.
 */
export function exportWorkersStalled(
  workers: readonly Pick<
    WipData,
    "name" | "count" | "createdOn" | "lastFetchedOn"
  >[],
  now: number,
  stallMs: number = EXPORT_WORKER_STALL_MS,
): boolean {
  if (
    REQUIRED_WORKER_QUEUES.some((name) => !workers.some((w) => w.name === name))
  ) {
    return true;
  }
  return workers.some(
    (worker) =>
      worker.count === 0 &&
      now - (worker.lastFetchedOn ?? worker.createdOn) > stallMs,
  );
}

/** The app jobs instance's state, for /api/health to report as `checks.queue`. */
export function exportQueueHealth(
  now: number = Date.now(),
): "unavailable" | "stalled" | "ok" {
  if (!boss) return "unavailable";
  return exportWorkersStalled(boss.getWipData(), now) ? "stalled" : "ok";
}

export const EXPORT_QUEUE_NAMES = {
  DOCUMENT_EXPORT: "document-export",
} as const;

/**
 * Queues no release works any more, deleted at every start with whatever
 * jobs they still held (pg-boss's deleteQueue does nothing for a queue that
 * is not there): `assembly-export`, the assembly dossier's, removed on
 * 2026-12-12 (I18N-12). A name may leave this list once no release that
 * created it can be rolled back to.
 */
export const RETIRED_QUEUE_NAMES = ["assembly-export"] as const;

/** The documentation package of an assembly (package/build.ts). */
export const PACKAGE_QUEUE_NAME = "assembly-package";

/**
 * The queues whose worker must be up on the app jobs instance: the document
 * export and the package (server/utils/export/worker.ts), the room's
 * images (seating/images.ts), the accounts' photos (auth/avatars.ts), the
 * images' clean-up (domain/imageCleanup.ts), the retention of the room's
 * photos (seating/retention.ts) and the daily retention of personal data
 * (domain/dataRetention.ts). Written out, not imported:
 * seating/images.ts and auth/avatars.ts import this module.
 */
const REQUIRED_WORKER_QUEUES = [
  EXPORT_QUEUE_NAMES.DOCUMENT_EXPORT,
  PACKAGE_QUEUE_NAME,
  "seating-images",
  "user-avatars",
  "document-images-cleanup",
  "seating-photo-retention",
  "data-retention",
] as const;

export type ExportQueueName =
  (typeof EXPORT_QUEUE_NAMES)[keyof typeof EXPORT_QUEUE_NAMES];

export { EXPORT_VARIANTS, type ExportVariant };

/**
 * Job payloads are validated again in the worker, so jobs queued by an
 * older version of the app fail cleanly instead of rendering garbage.
 */
export const documentExportJobSchema = z.object({
  assemblyId: z.string().min(1),
  /** The effective user (the account acted as, while impersonating): it owns the job. */
  requestedBy: z.string().min(1),
  /**
   * The impersonation the request ran under, for the audit trail. Optional,
   * so jobs queued before it existed still parse.
   */
  impersonationId: z.string().min(1).nullish(),
  locale: z.enum(EXPORT_LOCALES),
  /** Justified text (the reader's preference); jobs from before read true. */
  justified: z.boolean().default(true),
  documentId: z.string().min(1),
  variant: z.enum(EXPORT_VARIANTS),
});

export type DocumentExportJobData = z.infer<typeof documentExportJobSchema>;

export const packageJobSchema = z.object({
  assemblyId: z.string().min(1),
  locale: z.enum(EXPORT_LOCALES),
  editable: z.boolean(),
  /** Justified text; jobs from before read true. */
  justified: z.boolean().default(true),
});

export type PackageJobData = z.infer<typeof packageJobSchema>;

/** Where the pages of a text's clean PDF start (documentPages.ts). */
export const DOCUMENT_PAGES_QUEUE_NAME = "document-pages";

export const documentPagesJobSchema = z.object({
  documentId: z.string().min(1),
  version: z.enum(["base", "consolidated"]),
});

export type DocumentPagesJobData = z.infer<typeof documentPagesJobSchema>;
