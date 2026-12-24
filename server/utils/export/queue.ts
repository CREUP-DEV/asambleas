import { PgBoss, type WipData } from "pg-boss";
import { z } from "zod/v4";
import {
  databaseUrl,
  nitroShutdownTimeoutMs,
  readDriveConfig,
} from "../core/env";
import { logError, logInfo, logWarn } from "../core/logger";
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

/**
 * How long a running job may go without a sign of life before pg-boss gives
 * it to a worker again (a retry, within the queue's retryLimit). pg-boss
 * refreshes it every half of this while the handler runs, so a long render or
 * copy keeps its job, and one whose process died (SIGKILL, out of memory, a
 * host reboot) comes back in a minute or two instead of when it expires, up
 * to an hour later; until then a `stately` queue runs no other job of the
 * same key. Well above any stall of the event loop. Jobs take it when they
 * are queued: those from before still wait for their expiry.
 */
export const JOB_HEARTBEAT_SECONDS = 60;

/** What the `close` hooks after the jobs' and the jobs' own hand-back keep. */
const STOP_RESERVE_MS = 1500;
/**
 * The most the jobs running are waited for at shutdown, whatever
 * NITRO_SHUTDOWN_TIMEOUT allows (30 s when nobody set it, past Docker's own
 * default of 10 s).
 */
const STOP_MAX_MS = 6000;
/** pg-boss takes no less. */
const STOP_MIN_MS = 1000;

/**
 * How long stopAppJobs waits for the jobs running: inside Nitro's time for
 * the `close` hooks. pg-boss's default (30 s) outlasted it, so Nitro exited
 * first and the jobs stayed `active` until they expired.
 */
export function appJobsStopTimeoutMs(
  nitroTimeoutMs: number = nitroShutdownTimeoutMs(),
): number {
  return Math.max(
    STOP_MIN_MS,
    Math.min(nitroTimeoutMs - STOP_RESERVE_MS, STOP_MAX_MS),
  );
}

/**
 * Stops the app jobs instance, if it is started: its workers take nothing
 * more, the jobs running get appJobsStopTimeoutMs to end, and pg-boss fails
 * those still running, which queues their retry for the next process.
 */
export async function stopAppJobs(): Promise<void> {
  if (!boss) return;
  const timeout = appJobsStopTimeoutMs();
  const running = boss
    .getWipData()
    .filter((worker) => worker.count > 0)
    .map((worker) => worker.name);
  logInfo("export-worker.shutdown", { running, timeoutMs: timeout });
  await boss.stop({ timeout });
}

type QueueOptions = NonNullable<Parameters<PgBoss["createQueue"]>[1]>;

/**
 * Creates a queue whose jobs someone waits for (an export, the package, the
 * room's images, a Drive sync): its `send`, `update` and `upsert` NOTIFY the
 * instance (useListenNotify), whose workers fetch at once instead of at
 * their next poll. Their `work()` takes NOTIFIED_WORK_OPTIONS. createQueue
 * leaves a queue that exists as it was, so `notify` is set on it too, and
 * `heartbeatSeconds` (JOB_HEARTBEAT_SECONDS) when the queue takes one. The
 * daily queues stay without `notify`, polled every 60 s.
 */
export async function createNotifiedQueue(
  instance: PgBoss,
  name: string,
  options: QueueOptions,
): Promise<void> {
  await instance.createQueue(name, { ...options, notify: true });
  const { heartbeatSeconds } = options;
  await instance.updateQueue(name, {
    notify: true,
    ...(heartbeatSeconds === undefined ? {} : { heartbeatSeconds }),
  });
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
      heartbeatSeconds: JOB_HEARTBEAT_SECONDS,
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
    heartbeatSeconds: JOB_HEARTBEAT_SECONDS,
    deleteAfterSeconds: 24 * 3600,
  });

  // The pages of a text the package has not rendered (documentPages.ts):
  // one job per version and layout waiting at a time, not retried (the
  // reader asks again later).
  await createNotifiedQueue(instance, DOCUMENT_PAGES_QUEUE_NAME, {
    policy: "stately",
    retryLimit: 0,
    expireInSeconds: 900,
    heartbeatSeconds: JOB_HEARTBEAT_SECONDS,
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
export function getAppJobsInstanceForTests(): PgBoss | null {
  return boss;
}

/** Forgets the instance and the starters (tests only). */
export function resetExportQueueForTests(): void {
  boss = null;
  starting = null;
  starters.length = 0;
  degraded = null;
}

/**
 * How long an idle worker may go without a successful fetch before the
 * health check calls the queue stalled. Workers poll every 2 s, the daily
 * jobs' every 60 s.
 */
export const EXPORT_WORKER_STALL_MS = 5 * 60_000;

/**
 * The queues whose worker has stopped working: a required one has no worker
 * (requiredWorkerQueues: its starter failed, see onAppJobsStart), or an idle
 * worker has not fetched for `stallMs` (a database that stays unreachable).
 * A worker busy with a job is not judged: a package build takes minutes.
 */
export function stalledWorkerQueues(
  workers: readonly Pick<
    WipData,
    "name" | "count" | "createdOn" | "lastFetchedOn"
  >[],
  now: number,
  stallMs: number = EXPORT_WORKER_STALL_MS,
): string[] {
  const missing = requiredWorkerQueues().filter(
    (name) => !workers.some((worker) => worker.name === name),
  );
  const idle = workers
    .filter(
      (worker) =>
        worker.count === 0 &&
        now - (worker.lastFetchedOn ?? worker.createdOn) > stallMs,
    )
    .map((worker) => worker.name);
  return [...new Set([...missing, ...idle])];
}

export interface AppJobsHealth {
  state: "unavailable" | "stalled" | "ok";
  /** The queues that made it `stalled`. */
  stalledQueues: string[];
}

/** How long the jobs may be degraded before a log says so: not at each boot. */
export const APP_JOBS_ALERT_MS = 2 * 60_000;
/** How often it says so again while it lasts. */
export const APP_JOBS_ALERT_REPEAT_MS = 60 * 60_000;

let degraded: { since: number; loggedAt: number | null } | null = null;

/**
 * The app jobs instance's state, for /api/health to report as
 * `checks.queue`. The container's health check asks every 30 s, so this is
 * also where a degradation that lasts reaches the logs
 * (`app-jobs.degraded`, once an hour while it lasts, then
 * `app-jobs.recovered`): the answer stays 200, as restarting the app would
 * cut the room off without mending the queue.
 */
export function appJobsHealth(now: number = Date.now()): AppJobsHealth {
  const stalledQueues = boss ? stalledWorkerQueues(boss.getWipData(), now) : [];
  const state = !boss
    ? "unavailable"
    : stalledQueues.length > 0
      ? "stalled"
      : "ok";
  if (state === "ok") {
    if (degraded?.loggedAt) {
      logInfo("app-jobs.recovered", { afterMs: now - degraded.since });
    }
    degraded = null;
    return { state, stalledQueues };
  }
  degraded ??= { since: now, loggedAt: null };
  const due =
    degraded.loggedAt === null
      ? now - degraded.since >= APP_JOBS_ALERT_MS
      : now - degraded.loggedAt >= APP_JOBS_ALERT_REPEAT_MS;
  if (due) {
    degraded.loggedAt = now;
    logWarn("app-jobs.degraded", {
      state,
      queues: stalledQueues,
      forMs: now - degraded.since,
    });
  }
  return { state, stalledQueues };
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
 * seating/images.ts, auth/avatars.ts and drive/queue.ts import this module.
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

/** The Drive copy's (drive/queue.ts), whose workers only start configured. */
const DRIVE_WORKER_QUEUES = ["drive-sync", "drive-sync-reconcile"] as const;

function requiredWorkerQueues(): string[] {
  return [
    ...REQUIRED_WORKER_QUEUES,
    ...(readDriveConfig() ? DRIVE_WORKER_QUEUES : []),
  ];
}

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
