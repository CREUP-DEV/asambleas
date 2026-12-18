import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createError } from "h3";
import {
  EXPORT_QUEUE_NAMES,
  type ExportQueueName,
  type ExportVariant,
} from "./queue";
import type { ExportLocale } from "./labels";
import { exportStorageDir } from "../core/env";
import { fail } from "../core/http";
import { logError } from "../core/logger";
import type { Actor } from "../domain/actor";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";

export type ExportStatus = "queued" | "processing" | "done" | "failed";

export interface ExportMetadata {
  jobId: string;
  queueName: ExportQueueName;
  requestedBy: string;
  /** The impersonation the request ran under (absent in older metadata). */
  impersonationId?: string | null;
  assemblyId: string;
  documentId?: string;
  /** Document exports only. */
  variant?: ExportVariant;
  locale: ExportLocale;
  status: ExportStatus;
  filename: string;
  filePath: string;
  createdAt: string;
  updatedAt: string;
  error?: string;
}

const JOB_ID_PATTERN = /^[a-zA-Z0-9-]{10,120}$/;

export function validateExportJobId(jobId: string | undefined): string {
  if (!jobId || !JOB_ID_PATTERN.test(jobId)) {
    throw createError({ statusCode: 400, message: "Export job ID inválido" });
  }
  return jobId;
}

export function getExportStorageDir() {
  return resolve(exportStorageDir() ?? ".data/exports");
}

export function getExportPdfPath(jobId: string) {
  return join(getExportStorageDir(), `${jobId}.pdf`);
}

function getExportMetadataPath(jobId: string) {
  return join(getExportStorageDir(), `${jobId}.json`);
}

export async function ensureExportStorage() {
  await mkdir(getExportStorageDir(), { recursive: true });
}

export async function writeExportMetadata(metadata: ExportMetadata) {
  await ensureExportStorage();
  const nextMetadata: ExportMetadata = {
    ...metadata,
    updatedAt: new Date().toISOString(),
  };
  await writeFile(
    getExportMetadataPath(metadata.jobId),
    JSON.stringify(nextMetadata, null, 2),
    "utf8",
  );
}

export async function patchExportMetadata(
  jobId: string,
  patch: Partial<Omit<ExportMetadata, "jobId">>,
) {
  const current = await readExportMetadata(jobId);
  await writeExportMetadata({ ...current, ...patch, jobId });
}

export async function readExportMetadata(jobId: string) {
  validateExportJobId(jobId);
  let parsed: ExportMetadata;
  try {
    const raw = await readFile(getExportMetadataPath(jobId), "utf8");
    parsed = JSON.parse(raw) as ExportMetadata;
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") {
      throw exportNotFound();
    }
    throw error;
  }
  // An export of a queue no release works (the assembly dossier's, removed
  // on 2026-12-12) is gone as far as anyone asking is concerned. The
  // retention sweep deletes it once done or failed; one left queued stays.
  if (!isExportQueueName(parsed.queueName)) throw exportNotFound();
  return parsed;
}

function exportNotFound() {
  return createError({
    statusCode: 404,
    message: "Exportación no encontrada",
  });
}

function isExportQueueName(name: unknown): name is ExportQueueName {
  return (Object.values(EXPORT_QUEUE_NAMES) as unknown[]).includes(name);
}

export async function assertExportFileExists(metadata: ExportMetadata) {
  try {
    const fileStat = await stat(metadata.filePath);
    if (!fileStat.isFile()) {
      throw new Error("Export path is not a file");
    }
  } catch {
    throw createError({
      statusCode: 404,
      message: "PDF no disponible. La exportación puede no haber finalizado.",
    });
  }
}

/**
 * Who may poll or download an export: its requester (the effective user
 * who asked for it, `requestedBy`) or whoever manages documents
 * (`document:manage`; every export is a document's). 403 otherwise.
 */
export function requireExportReader(
  actor: Actor,
  metadata: Pick<ExportMetadata, "requestedBy">,
): void {
  if (metadata.requestedBy === actor.user.id) return;
  if (actor.can(PERMISSION_KEYS.DOCUMENT_MANAGE)) return;
  fail(403, "Acceso denegado");
}

export function buildExportFilename(parts: string[]) {
  return `${parts
    .join("-")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")}.pdf`;
}

export function getExportMetadataDir(filePath: string) {
  return dirname(filePath);
}

/**
 * Deletes an export's metadata, whether or not it exists. Whether a file
 * went: a missing one is not an error, and any other failure is logged,
 * never thrown (the enqueue's rollback and the retention sweep go on).
 */
export async function deleteExportMetadata(jobId: string): Promise<boolean> {
  validateExportJobId(jobId);
  return removeExportFile(getExportMetadataPath(jobId));
}

/**
 * An export's own file in EXPORT_STORAGE_DIR, `<jobId>.pdf` or
 * `<jobId>.json`, or null for any other name (`packages/`, a stray file).
 */
export function parseExportFileName(
  name: string,
): { jobId: string; kind: "pdf" | "json" } | null {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const jobId = name.slice(0, dot);
  const extension = name.slice(dot + 1);
  if (extension !== "pdf" && extension !== "json") return null;
  if (!JOB_ID_PATTERN.test(jobId)) return null;
  return { jobId, kind: extension };
}

/**
 * Deletes both files of an export, the PDF first (a metadata left alone
 * says `done` and the download answers 404; a PDF left alone would have no
 * owner). How many files went; a missing one is not an error, others are
 * logged.
 */
export async function removeExportFiles(jobId: string): Promise<number> {
  validateExportJobId(jobId);
  let removed = 0;
  if (await removeExportFile(getExportPdfPath(jobId))) removed += 1;
  if (await deleteExportMetadata(jobId)) removed += 1;
  return removed;
}

/** Unlinks one file: true if it went, false if missing or busy (logged). */
async function removeExportFile(path: string): Promise<boolean> {
  try {
    await unlink(path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code !== "ENOENT") {
      logError("export.storage", error, { action: "remove", code });
    }
    return false;
  }
}
