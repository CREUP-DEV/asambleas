import { sql, type SQL } from "drizzle-orm";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { PgBoss } from "pg-boss";
import { db } from "../../db";
import { ASSEMBLY_TIME_ZONE } from "../../../shared/utils/calendar";
import { logError, logInfo } from "../core/logger";
import {
  getExportStorageDir,
  parseExportFileName,
  removeExportFiles,
} from "../export/storage";

/**
 * The daily retention of personal data (docs/design.md, "Data retention";
 * GDPR art. 5.1.e). Each step is a plain statement run in batches of
 * RETENTION_BATCH_ROWS, each its own short transaction, so the job never
 * holds a long lock. It records no audit row nor event (a row a day would
 * fill Activity with nothing anyone did): `data.retention` logs the counts.
 * The room's photos have their own job (server/utils/seating/retention.ts),
 * and `events` is never touched (the assembly's history; nextMemberSeq reads
 * it).
 */

export const DATA_RETENTION_QUEUE = "data-retention";
/**
 * 04:15 Madrid time: before the room's photos (04:30), the images' clean-up
 * (04:45) and the Intranet jobs (05:00, 05:30), never during a session.
 */
const DATA_RETENTION_CRON = "15 4 * * *";

/**
 * How long each kind of personal data is kept (docs/design.md, "Data
 * retention", which lists the same periods: change both together).
 *
 * - `clientDataMonths`: the IP and user agent of `audit_log` and
 *   `impersonations` rows are cleared after this; the rows stay.
 * - `expiredSessionDays`: a better-auth session expired this long ago is
 *   deleted (better-auth only deletes one it reads after expiry). A
 *   verification goes as soon as it expires.
 * - `exportDays`: an export's PDF and metadata (`<jobId>.pdf`, `.json` in
 *   EXPORT_STORAGE_DIR) go this long after it finished (done or failed),
 *   and a lone PDF this long after it was written. One still queued or
 *   processing stays.
 *
 * The reading time (`document_views`), the email log (`email_deliveries`)
 * and the notification outbox are kept with no period: the accounts are the
 * councils' institutional ones, not personal, and the association keeps that
 * history (user's decision of 2026-12-10).
 */
export const RETENTION_PERIODS = {
  clientDataMonths: 12,
  expiredSessionDays: 7,
  exportDays: 7,
} as const;

/** Rows one statement deletes or clears at most. */
export const RETENTION_BATCH_ROWS = 5_000;
/** A run stops a step after this many full batches (5 million rows). */
export const RETENTION_MAX_BATCHES = 1_000;

const DAY_MS = 86_400_000;

/**
 * `months` calendar months before `now`, at the same UTC time, on the same
 * day or the month's last one (31 March less one month is 28 or 29
 * February, never 3 March).
 */
export function monthsBefore(now: Date, months: number): Date {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() - months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      year,
      month,
      Math.min(now.getUTCDate(), lastDay),
      now.getUTCHours(),
      now.getUTCMinutes(),
      now.getUTCSeconds(),
      now.getUTCMilliseconds(),
    ),
  );
}

export interface RetentionCutoffs {
  /** audit_log and impersonations rows before this lose IP and user agent. */
  clientData: Date;
  /** Sessions that expired before this go. */
  sessions: Date;
  /** Verifications that expired before this go. */
  verifications: Date;
  /** Exports finished before this go. */
  exports: Date;
}

/** Every cutoff of a run at `now` (RETENTION_PERIODS). */
export function retentionCutoffs(now: Date): RetentionCutoffs {
  return {
    clientData: monthsBefore(now, RETENTION_PERIODS.clientDataMonths),
    sessions: new Date(
      now.getTime() - RETENTION_PERIODS.expiredSessionDays * DAY_MS,
    ),
    verifications: now,
    exports: new Date(now.getTime() - RETENTION_PERIODS.exportDays * DAY_MS),
  };
}

/** How far a run of inBatches got: the rows touched so far. */
export interface BatchProgress {
  total: number;
}

/**
 * Runs `batch` (one statement touching at most `size` rows, returning how
 * many it touched) until one touches fewer, or `maxBatches` were full.
 * Each call is its own statement and transaction: never wrap this in one.
 * The total touched. Each batch adds its rows to `progress` as it ends, so
 * a caller that owns it still knows what the earlier batches did when a
 * later one throws (those batches are committed).
 */
export async function inBatches(
  batch: () => Promise<number>,
  {
    size = RETENTION_BATCH_ROWS,
    maxBatches = RETENTION_MAX_BATCHES,
    progress = { total: 0 },
  }: { size?: number; maxBatches?: number; progress?: BatchProgress } = {},
): Promise<number> {
  for (let round = 0; round < maxBatches; round += 1) {
    const touched = await batch();
    progress.total += touched;
    if (touched < size) return progress.total;
  }
  logInfo("data.retention", {
    action: "batch_cap",
    total: progress.total,
    maxBatches,
  });
  return progress.total;
}

/** Runs one statement and gives how many rows it touched. */
async function touched(statement: SQL): Promise<number> {
  const result = await db.execute(statement);
  return result.rowCount ?? 0;
}

/**
 * The statements, by step. Each touches at most RETENTION_BATCH_ROWS rows
 * picked by its key, and only rows it still has to touch (a cleared IP is
 * not matched again), so the batches end.
 */
export function retentionStatements(
  cutoffs: RetentionCutoffs,
  size: number = RETENTION_BATCH_ROWS,
) {
  return {
    auditClientData: sql`
      update audit_log set ip_address = null, user_agent = null
      where id in (
        select id from audit_log
        where created_at < ${cutoffs.clientData}
          and (ip_address is not null or user_agent is not null)
        limit ${size}
      )`,
    impersonationClientData: sql`
      update impersonations set ip_address = null, user_agent = null
      where id in (
        select id from impersonations
        where started_at < ${cutoffs.clientData}
          and (ip_address is not null or user_agent is not null)
        limit ${size}
      )`,
    sessions: sql`
      delete from sessions
      where id in (
        select id from sessions
        where expires_at < ${cutoffs.sessions}
        limit ${size}
      )`,
    verifications: sql`
      delete from verifications
      where id in (
        select id from verifications
        where expires_at < ${cutoffs.verifications}
        limit ${size}
      )`,
  } satisfies Record<string, SQL>;
}

export type RetentionTableStep = keyof ReturnType<typeof retentionStatements>;

// Exports ---------------------------------------------------------------------

/** The files of one export found in EXPORT_STORAGE_DIR. */
export interface ExportJobFiles {
  jobId: string;
  pdf?: { mtimeMs: number };
  /** `metadata` is the parsed JSON, or null when it could not be read. */
  json?: { mtimeMs: number; metadata: unknown };
}

function timeOf(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

/**
 * Whether an export's files are due (RETENTION_PERIODS.exportDays):
 *
 * - with readable metadata, only `done` or `failed` (any other status, a
 *   later one included, stays), by its `updatedAt` (the last change of
 *   status), else `createdAt`, else the file's mtime;
 * - with metadata that cannot be read (half written, corrupt) or has no
 *   status, by the newest mtime of its files;
 * - a PDF with no metadata, by its mtime.
 */
export function exportJobDue(files: ExportJobFiles, cutoff: Date): boolean {
  const limit = cutoff.getTime();
  if (files.json) {
    const metadata = files.json.metadata;
    const status =
      metadata && typeof metadata === "object"
        ? (metadata as { status?: unknown }).status
        : undefined;
    if (typeof status === "string") {
      if (status !== "done" && status !== "failed") return false;
      const record = metadata as { updatedAt?: unknown; createdAt?: unknown };
      const at =
        timeOf(record.updatedAt) ??
        timeOf(record.createdAt) ??
        files.json.mtimeMs;
      return at < limit;
    }
    const newest = Math.max(files.json.mtimeMs, files.pdf?.mtimeMs ?? 0);
    return newest < limit;
  }
  return files.pdf !== undefined && files.pdf.mtimeMs < limit;
}

/**
 * Groups the export files of a folder listing by job; any other entry
 * (`packages/`, a stray file) is left out.
 */
export function groupExportFiles(
  names: readonly string[],
): Map<string, { pdf: boolean; json: boolean }> {
  const jobs = new Map<string, { pdf: boolean; json: boolean }>();
  for (const name of names) {
    const parsed = parseExportFileName(name);
    if (!parsed) continue;
    const job = jobs.get(parsed.jobId) ?? { pdf: false, json: false };
    job[parsed.kind] = true;
    jobs.set(parsed.jobId, job);
  }
  return jobs;
}

export interface ExportSweepResult {
  /** Exports whose files went. */
  jobs: number;
  /** Files deleted. */
  files: number;
}

/**
 * Deletes the exports due at `cutoff` from EXPORT_STORAGE_DIR (only its
 * top level: `packages/` has its own sweep). A file that vanishes meanwhile
 * is skipped; a missing folder is nothing to do.
 */
export async function sweepExpiredExports(
  cutoff: Date,
): Promise<ExportSweepResult> {
  const dir = getExportStorageDir();
  let names: string[];
  try {
    names = (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { jobs: 0, files: 0 };
    }
    throw error;
  }

  const result: ExportSweepResult = { jobs: 0, files: 0 };
  for (const [jobId, present] of groupExportFiles(names)) {
    const files: ExportJobFiles = { jobId };
    try {
      if (present.pdf) {
        files.pdf = {
          mtimeMs: (await stat(join(dir, `${jobId}.pdf`))).mtimeMs,
        };
      }
      if (present.json) {
        const path = join(dir, `${jobId}.json`);
        const { mtimeMs } = await stat(path);
        let metadata: unknown = null;
        try {
          metadata = JSON.parse(await readFile(path, "utf8"));
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === "ENOENT") throw error;
          // Unreadable: judged by its mtime (exportJobDue).
        }
        files.json = { mtimeMs, metadata };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") continue;
      throw error;
    }
    if (!exportJobDue(files, cutoff)) continue;
    const removed = await removeExportFiles(jobId);
    if (removed > 0) {
      result.jobs += 1;
      result.files += removed;
    }
  }
  return result;
}

// The run ---------------------------------------------------------------------

export type DataRetentionResult = Record<RetentionTableStep, number> & {
  exportJobs: number;
  exportFiles: number;
};

/**
 * One run: every table step, then the exports' sweep. A step that fails is
 * logged and the others still run; the run then throws its first failure,
 * so pg-boss tries again. Logs `data.retention` with the counts only (a
 * failed step counts the batches it committed before failing).
 */
export async function runDataRetention(
  now = new Date(),
): Promise<DataRetentionResult> {
  const cutoffs = retentionCutoffs(now);
  const statements = retentionStatements(cutoffs);
  const result: DataRetentionResult = {
    auditClientData: 0,
    impersonationClientData: 0,
    sessions: 0,
    verifications: 0,
    exportJobs: 0,
    exportFiles: 0,
  };
  let failure: unknown = null;

  for (const step of Object.keys(statements) as RetentionTableStep[]) {
    // Owned here so a failed step still reports the batches it committed.
    const progress: BatchProgress = { total: 0 };
    try {
      await inBatches(() => touched(statements[step]), { progress });
    } catch (error) {
      logError("data.retention", error, { step, touched: progress.total });
      failure ??= error;
    }
    result[step] = progress.total;
  }

  try {
    const swept = await sweepExpiredExports(cutoffs.exports);
    result.exportJobs = swept.jobs;
    result.exportFiles = swept.files;
  } catch (error) {
    logError("data.retention", error, { step: "exports" });
    failure ??= error;
  }

  logInfo("data.retention", { ...result });
  if (failure) throw failure;
  return result;
}

/**
 * Creates the queue (idempotent, on every boot), schedules the retention
 * daily and starts its worker. Registered by server/plugins/data-retention.ts.
 */
export async function setupDataRetentionSchedule(
  boss: Pick<PgBoss, "createQueue" | "schedule" | "work">,
): Promise<void> {
  await boss.createQueue(DATA_RETENTION_QUEUE, {
    retryLimit: 2,
    retryDelay: 600,
    expireInSeconds: 30 * 60,
    deleteAfterSeconds: 30 * 24 * 3600,
  });
  await boss.schedule(DATA_RETENTION_QUEUE, DATA_RETENTION_CRON, null, {
    tz: ASSEMBLY_TIME_ZONE,
    // A server that was down at 04:15 runs it once when it comes back.
    missed: "once",
  });
  await boss.work<unknown>(
    DATA_RETENTION_QUEUE,
    { batchSize: 1, pollingIntervalSeconds: 60 },
    async () => {
      await runDataRetention();
    },
  );
}
