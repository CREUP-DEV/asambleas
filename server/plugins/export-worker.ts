import { mkdir, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import type { TDocumentDefinitions } from "pdfmake/interfaces";
import type { Job } from "pg-boss";
import type { z } from "zod/v4";
import { logInfo, logWarn, logError } from "../utils/core/logger";
import {
  buildAssemblyExportData,
  buildDocumentExportData,
} from "../utils/export/buildData";
import { loadExportLabels } from "../utils/export/labels";
import { PdfRenderLimitError, renderPdf } from "../utils/export/pdfRender";
import {
  DOCUMENT_PAGES_QUEUE_NAME,
  EXPORT_QUEUE_NAMES,
  EXPORT_RETRY_LIMIT,
  NOTIFIED_WORK_OPTIONS,
  PACKAGE_QUEUE_NAME,
  documentPagesJobSchema,
  assemblyExportJobSchema,
  documentExportJobSchema,
  packageJobSchema,
  EXPORT_QUEUE_BOOT_ATTEMPTS,
  getExportQueue,
  getExportQueueInstance,
  onExportQueueStart,
} from "../utils/export/queue";
import {
  packageBuildEnded,
  packageBuildProgress,
  packageBuildStarted,
  packageKey,
} from "../utils/export/package/service";
import { ExportRejectedError } from "../utils/export/rules";
import {
  getExportMetadataDir,
  patchExportMetadata,
  readExportMetadata,
} from "../utils/export/storage";

/*
 * The code that builds exports loads with the first job that needs it, not
 * at boot: pdfBuilder (MathJax, temml), the fonts (fontkit), the package
 * (JSZip, docx, linkedom). Most of the time no export runs, and it would
 * only sit in the heap. Node keeps each module once loaded.
 */
const exportAssets = () => import("../utils/export/assets");
const pdfBuilder = () => import("../utils/export/pdfBuilder");

/** Metadata is written before the job is queued; without it the job is void. */
async function readExportMetadataWithRetry(jobId: string) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await readExportMetadata(jobId);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  logError("export-worker.metadata", lastError, { jobId });
  throw new ExportRejectedError("Export metadata missing or unreadable");
}

/**
 * `load` reads the data (buildData.ts: database queries) and answers how to
 * build the definition, which is built here; pdfmake lays it out in the
 * render process (pdfRender.ts), so the app keeps answering meanwhile. The
 * time of each stage is logged on its own.
 */
async function writePdf(
  job: Job<unknown>,
  filePath: string,
  load: () => Promise<() => TDocumentDefinitions>,
) {
  const started = performance.now();
  const build = await load();
  const loadedAt = performance.now();
  const definition = build();
  const builtAt = performance.now();
  const { loadPdfFonts } = await exportAssets();
  const { pdf, maxRssKb, waitedMs } = await renderPdf(
    definition,
    await loadPdfFonts(),
  );
  // Without the wait for the render slot (the other queue's render).
  const renderMs = Math.round(performance.now() - builtAt) - waitedMs;
  await mkdir(getExportMetadataDir(filePath), { recursive: true });
  await writeFile(filePath, pdf);
  await patchExportMetadata(job.id, { status: "done", error: undefined });
  logInfo("export-worker.timing", {
    jobId: job.id,
    queue: job.name,
    buildDataMs: Math.round(loadedAt - started),
    definitionMs: Math.round(builtAt - loadedAt),
    waitMs: waitedMs,
    renderMs,
    maxRssKb,
    bytes: pdf.length,
  });
}

/** Job payloads queued by an older version of the app fail without retry. */
function parseJobData<S extends z.ZodType>(
  schema: S,
  data: unknown,
): z.infer<S> {
  const parsed = schema.safeParse(data);
  if (!parsed.success)
    throw new ExportRejectedError("Invalid export job payload");
  return parsed.data;
}

async function processAssemblyExport(job: Job<unknown>) {
  const data = parseJobData(assemblyExportJobSchema, job.data);
  const metadata = await readExportMetadataWithRetry(job.id);
  await patchExportMetadata(job.id, { status: "processing", error: undefined });
  await writePdf(job, metadata.filePath, async () => {
    const [{ buildAssemblyPdf }, { loadBrand }] = await Promise.all([
      pdfBuilder(),
      exportAssets(),
    ]);
    const [exportData, letterhead] = await Promise.all([
      buildAssemblyExportData(data),
      loadBrand(),
      loadExportLabels(data.locale),
    ]);
    return () =>
      buildAssemblyPdf(exportData, data.locale, letterhead, {
        justified: data.justified,
      });
  });
}

async function processDocumentExport(job: Job<unknown>) {
  const data = parseJobData(documentExportJobSchema, job.data);
  const metadata = await readExportMetadataWithRetry(job.id);
  await patchExportMetadata(job.id, { status: "processing", error: undefined });
  await writePdf(job, metadata.filePath, async () => {
    const [{ buildDocumentPdf }, { loadBrand }] = await Promise.all([
      pdfBuilder(),
      exportAssets(),
    ]);
    const [exportData, letterhead] = await Promise.all([
      buildDocumentExportData(data),
      loadBrand(),
      loadExportLabels(data.locale),
    ]);
    return () =>
      buildDocumentPdf(exportData, data.locale, letterhead, {
        justified: data.justified,
      });
  });
}

/**
 * A rejected export (the requester can no longer export it) is marked
 * failed and completes, so pg-boss does not retry it. Other errors are
 * retried: the metadata goes back to queued, so clients keep polling, and
 * only the last attempt marks it failed.
 */
async function processJob(
  job: Job<unknown>,
  processor: (job: Job<unknown>) => Promise<void>,
) {
  try {
    await processor(job);
  } catch (error) {
    // A render that ran out of heap, time or room would do it again.
    const rejected =
      error instanceof ExportRejectedError ||
      error instanceof PdfRenderLimitError;
    const final = rejected || job.retryCount >= EXPORT_RETRY_LIMIT;
    const message =
      error instanceof Error ? error.message : "Unknown export error";
    try {
      await patchExportMetadata(job.id, {
        status: final ? "failed" : "queued",
        error: message,
      });
    } catch (metadataError) {
      logError("export-worker.metadata", metadataError);
    }
    if (rejected) {
      logWarn("export-worker.rejected", { jobId: job.id, reason: message });
      return;
    }
    logError("export-worker.job", error, {
      jobId: job.id,
      retryCount: job.retryCount,
    });
    throw error;
  }
}

/**
 * Builds a documentation package (package/build.ts). A payload from an
 * older version is dropped; a failed build is retried once by pg-boss, and
 * the endpoints read the progress and the failure from memory.
 */
async function processPackageJob(job: Job<unknown>) {
  const parsed = packageJobSchema.safeParse(job.data);
  if (!parsed.success) {
    logWarn("package.job", { jobId: job.id, reason: "invalid payload" });
    return;
  }
  const data = parsed.data;
  const key = packageKey(data.assemblyId, data.locale, {
    editable: data.editable,
    justified: data.justified,
  });
  packageBuildStarted(key);
  try {
    const { buildPackage } = await import("../utils/export/package/build");
    await buildPackage(data, (done, total) =>
      packageBuildProgress(key, done, total),
    );
    packageBuildEnded(key);
  } catch (error) {
    logError("package.job", error, {
      jobId: job.id,
      retryCount: job.retryCount,
    });
    packageBuildEnded(key, { failed: true, retrying: job.retryCount < 1 });
    throw error;
  }
}

let packagesSwept = false;

export default defineNitroPlugin(async (nitroApp) => {
  if (!process.env.DATABASE_URL) {
    logWarn("export-worker.init", {
      reason: "DATABASE_URL not set, skipping pg-boss setup",
    });
    return;
  }

  // Registered through the shared start, so the workers come up with the
  // instance even when this boot start gives up and a request starts it
  // later: otherwise that instance would queue jobs nobody works.
  onExportQueueStart("export-worker", async (boss) => {
    await boss.work<unknown>(
      EXPORT_QUEUE_NAMES.ASSEMBLY_EXPORT,
      { batchSize: 1, ...NOTIFIED_WORK_OPTIONS },
      async (jobs: Job<unknown>[]) => {
        for (const job of jobs) {
          await processJob(job, processAssemblyExport);
        }
      },
    );

    await boss.work<unknown>(
      EXPORT_QUEUE_NAMES.DOCUMENT_EXPORT,
      { batchSize: 1, ...NOTIFIED_WORK_OPTIONS },
      async (jobs: Job<unknown>[]) => {
        for (const job of jobs) {
          await processJob(job, processDocumentExport);
        }
      },
    );

    // Before the first package build of this process: what a release of
    // another layout left (a ZIP never handed out, pieces only it holds).
    if (!packagesSwept) {
      packagesSwept = true;
      const { sweepAllPackageDirs } =
        await import("../utils/export/package/storage");
      await sweepAllPackageDirs();
    }

    // One package build at a time, whichever assembly: each piece also
    // waits for the render slot like any other export.
    await boss.work<unknown>(
      PACKAGE_QUEUE_NAME,
      { batchSize: 1, ...NOTIFIED_WORK_OPTIONS },
      async (jobs: Job<unknown>[]) => {
        for (const job of jobs) await processPackageJob(job);
      },
    );

    // The pages of a text the package has not rendered (documentPages.ts),
    // one at a time; each render waits for the render slot. A failure is
    // logged and dropped: the reader asks again later.
    await boss.work<unknown>(
      DOCUMENT_PAGES_QUEUE_NAME,
      { batchSize: 1, ...NOTIFIED_WORK_OPTIONS },
      async (jobs: Job<unknown>[]) => {
        for (const job of jobs) {
          const parsed = documentPagesJobSchema.safeParse(job.data);
          if (!parsed.success) continue;
          try {
            const { processDocumentPagesJob } =
              await import("../utils/export/documentPages");
            await processDocumentPagesJob(parsed.data);
          } catch (error) {
            logWarn("document-pages.job", {
              jobId: job.id,
              documentId: parsed.data.documentId,
              reason: error instanceof Error ? error.message : String(error),
            });
          }
        }
      },
    );
  });

  nitroApp.hooks.hook("close", async () => {
    logInfo("export-worker.shutdown", {});
    await getExportQueueInstance()?.stop();
  });

  try {
    await getExportQueue({ attempts: EXPORT_QUEUE_BOOT_ATTEMPTS });
    logInfo("export-worker.init", { message: "pg-boss worker started" });
  } catch (error) {
    logError("export-worker.init", error);
  }
});
