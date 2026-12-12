import { randomUUID } from "node:crypto";
import type { H3Event } from "h3";
import { createError } from "h3";
import { AUDIT_ACTIONS } from "~~/shared/constants/activity";
import { db } from "../../db";
import { logError } from "../core/logger";
import { recordAudit } from "../domain/audit";
import { exportAuditTarget } from "./audit";
import {
  getExportQueue,
  type DocumentExportJobData,
  type EXPORT_QUEUE_NAMES,
} from "./queue";
import {
  buildExportFilename,
  deleteExportMetadata,
  getExportPdfPath,
  readExportMetadata,
  writeExportMetadata,
} from "./storage";

type ExportRequest = {
  queueName: typeof EXPORT_QUEUE_NAMES.DOCUMENT_EXPORT;
  data: Omit<DocumentExportJobData, "impersonationId">;
};

/** Thrown inside the transaction when pg-boss does not take the job. */
class ExportNotQueuedError extends Error {}

type EnqueueRequest = ExportRequest & {
  filenameParts: string[];
  event: H3Event;
  /** The requester: requireActor's Actor (`data.requestedBy` is its user). */
  actor: { user: { id: string }; impersonation?: { id: string } | null };
};

type ExportJobData = ExportRequest["data"] & {
  impersonationId: string | null;
};

/**
 * The last job queued for each dedupe key (exportDedupeKey), as the promise
 * of its id (null if it could not be queued). The app is one process, so
 * this map sees every request; after a restart the first request of a key
 * queues a new job.
 */
const latestExports = new Map<string, Promise<string | null>>();

/**
 * Every input of the render: the queue and every field of the job data,
 * sorted by name (who asks and under which impersonation, so each job's
 * audit trail stays true, the assembly, the document and its variant, the
 * language, the alignment, and any option added later). Two requests share
 * a job only when all of them are equal.
 */
export function exportDedupeKey(
  queueName: ExportRequest["queueName"],
  data: ExportJobData,
): string {
  const fields = Object.entries(data)
    .map(([name, value]) => [name, value ?? null] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify([queueName, fields]);
}

/** Forgets the jobs known per key (tests only). */
export function resetExportDedupeForTests(): void {
  latestExports.clear();
}

/**
 * Whether an export is still waiting in the queue (its metadata says so). A
 * job that started rendering may already have read the data, so it is not
 * reused: the request could come after a change it does not show.
 */
async function exportStillQueued(jobId: string): Promise<boolean> {
  try {
    const metadata = await readExportMetadata(jobId);
    return metadata.status === "queued";
  } catch {
    // Missing (404) or unreadable: a new job is queued instead.
    return false;
  }
}

/**
 * Queues a PDF export and returns its job id, or the id of the same export
 * still waiting in the queue (INF-1): a second request with every render
 * input equal (exportDedupeKey) while the first job is `queued` returns that
 * job instead of queuing another render. The job reads the data when it
 * starts, so it shows everything the second request could see. A job that
 * is rendering, done, failed or lost is never reused: the request queues a
 * new one (and later equal requests join that one). Every request is
 * recorded as `export.request`, a reused one with the existing `jobId` and
 * `reused: true`; if that row cannot be written, the answer is 503 and the
 * existing job is left as it is.
 *
 * Two requests at the same moment share one job: the key's promise is set
 * before anything is awaited.
 */
export async function enqueueExport(
  request: EnqueueRequest,
): Promise<{ jobId: string }> {
  const impersonationId = request.actor.impersonation?.id ?? null;
  const data: ExportJobData = { ...request.data, impersonationId };
  const key = exportDedupeKey(request.queueName, data);

  for (;;) {
    const latest = latestExports.get(key);
    if (!latest) break;
    const existingId = await latest;
    if (existingId && (await exportStillQueued(existingId))) {
      await recordReusedRequest(request, data, existingId);
      return { jobId: existingId };
    }
    // Another request may have queued a newer job meanwhile: check that one.
    if (latestExports.get(key) === latest) {
      latestExports.delete(key);
      break;
    }
  }

  // Set before any await, so a request arriving now joins this job.
  const queued = queueExport(request, data);
  const latest = queued.then(
    ({ jobId }) => jobId,
    () => null,
  );
  latestExports.set(key, latest);
  void latest.then((jobId) => {
    if (jobId === null && latestExports.get(key) === latest) {
      latestExports.delete(key);
    }
  });
  return queued;
}

/** Records a request answered with a job already queued or rendering. */
async function recordReusedRequest(
  request: EnqueueRequest,
  data: ExportJobData,
  jobId: string,
): Promise<void> {
  try {
    await recordAudit(db, {
      event: request.event,
      actor: request.actor,
      action: AUDIT_ACTIONS.EXPORT_REQUEST,
      ...exportAuditTarget(data),
      assemblyId: data.assemblyId,
      after: {
        jobId,
        documentId: data.documentId,
        variant: data.variant,
        locale: data.locale,
        reused: true,
      },
    });
  } catch (error) {
    logError("export.enqueue", error, { reused: true });
    throw createError({
      statusCode: 503,
      message: "No se pudo iniciar la exportación",
    });
  }
}

/**
 * Writes the export metadata (owner, file name, status) and queues the job
 * under the same id. Metadata goes first so the worker always finds it; it
 * is removed again if the job cannot be queued.
 *
 * The request is recorded as `export.request` (actor and impersonation from
 * `actor`, IP and user agent from `event`) in a transaction around the
 * queuing: a job that cannot be queued leaves no row, and a row that cannot
 * be written queues no job. The impersonation also goes into the job data
 * and the metadata.
 */
async function queueExport(
  request: EnqueueRequest,
  data: ExportJobData,
): Promise<{ jobId: string }> {
  const jobId = randomUUID();
  const now = new Date().toISOString();
  const { impersonationId } = data;
  const documentFields = {
    documentId: request.data.documentId,
    variant: request.data.variant,
  };

  try {
    await db.transaction(async (tx) => {
      await recordAudit(tx, {
        event: request.event,
        actor: request.actor,
        action: AUDIT_ACTIONS.EXPORT_REQUEST,
        ...exportAuditTarget(data),
        assemblyId: data.assemblyId,
        after: {
          jobId,
          ...documentFields,
          locale: data.locale,
        },
      });

      const boss = await getExportQueue();
      await writeExportMetadata({
        jobId,
        queueName: request.queueName,
        requestedBy: data.requestedBy,
        impersonationId,
        assemblyId: data.assemblyId,
        ...documentFields,
        locale: data.locale,
        status: "queued",
        filename: buildExportFilename(request.filenameParts.filter(Boolean)),
        filePath: getExportPdfPath(jobId),
        createdAt: now,
        updatedAt: now,
      });

      const queuedId = await boss.send(request.queueName, data, {
        id: jobId,
      });
      if (!queuedId) throw new ExportNotQueuedError("Job not queued");
    });
    return { jobId };
  } catch (error) {
    logError("export.enqueue", error);
    await deleteExportMetadata(jobId);
  }

  throw createError({
    statusCode: 503,
    message: "No se pudo iniciar la exportación",
  });
}
