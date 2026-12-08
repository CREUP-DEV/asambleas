import { and, eq } from "drizzle-orm";
import { db } from "../../db";
import { assemblies, documentPageMaps, documents } from "../../db/schema";
import { logInfo, logWarn } from "../core/logger";
import { hasCover } from "./brand";
import { loadExportLabels, type ExportLocale } from "./labels";
import {
  cleanDocumentPageKey,
  forgetQueuedPages,
  PAGE_MAP_LOCALE,
  pageSource,
  type CleanDocumentSource,
  type PageVersion,
} from "./pageKeys";
import { buildPageMap, type RawPages } from "./pageMap";
import type { ExportAssembly } from "./pdfBuilder";
import type { DocumentPagesJobData } from "./queue";

/**
 * The pages of a text's clean PDF, for the web text (user's decisions of
 * 2026-11-21; pageMap.ts). The reference is the documentation package's
 * Spanish PDF: the text as presented (the base version, no vote) and,
 * once voted, the consolidated one (corrected or conciliated versions
 * included). The package stores the map whenever it renders one of them
 * (build.ts); for a text it has not rendered, a reader's request
 * (pageKeys.ts) queues the `document-pages` job, which lays out the same
 * definition. The PDF builder, the fonts and the render load with the
 * job's first run.
 */

/** Stores the map of a text's render; a failure only leaves it missing. */
export async function storeDocumentPages(
  assembly: Pick<ExportAssembly, "label" | "number" | "type">,
  document: CleanDocumentSource,
  version: PageVersion,
  locale: ExportLocale,
  order: readonly string[],
  raw: RawPages,
): Promise<void> {
  await loadExportLabels(locale);
  const target = cleanDocumentPageKey(assembly, document, version, locale);
  if (!target) return;
  try {
    const map = buildPageMap(order, raw, hasCover(document.kind) ? 1 : 0);
    const values = {
      layoutKey: target.key,
      totalPages: map.total,
      starts: map.starts,
      createdAt: new Date(),
    };
    await db
      .insert(documentPageMaps)
      .values({ versionId: target.versionId, locale, ...values })
      .onConflictDoUpdate({
        target: [documentPageMaps.versionId, documentPageMaps.locale],
        set: values,
      });
  } catch (error) {
    logWarn("document-pages.store", {
      documentId: document.id,
      version,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * The `document-pages` job: renders the text's PDF as the package would,
 * with its blocks tagged, and stores where its pages start. Nothing to do
 * when the document is gone or no longer public, or the map is current.
 */
export async function processDocumentPagesJob(
  data: DocumentPagesJobData,
): Promise<void> {
  const document = await db.query.documents.findFirst({
    where: eq(documents.id, data.documentId),
  });
  if (!document) return;
  const assembly = await db.query.assemblies.findFirst({
    where: eq(assemblies.id, document.assemblyId),
  });
  if (!assembly) return;
  const source = await pageSource(assembly, document);
  if (!source) return;
  await loadExportLabels(PAGE_MAP_LOCALE);
  const target = cleanDocumentPageKey(
    source.assembly,
    source.document,
    data.version,
    PAGE_MAP_LOCALE,
  );
  if (!target) return;
  const isCurrent = async () => {
    const [current] = await db
      .select({ layoutKey: documentPageMaps.layoutKey })
      .from(documentPageMaps)
      .where(
        and(
          eq(documentPageMaps.versionId, target.versionId),
          eq(documentPageMaps.locale, PAGE_MAP_LOCALE),
        ),
      );
    return current?.layoutKey === target.key;
  };
  if (await isCurrent()) {
    forgetQueuedPages(target);
    return;
  }

  const started = Date.now();
  const [
    { loadBrand, loadPdfFonts },
    { cleanDocumentDefinition },
    { renderPdfBatch },
  ] = await Promise.all([
    import("./assets"),
    import("./package/documentPdf"),
    import("./pdfRender"),
  ]);
  const { definition, order } = await cleanDocumentDefinition(
    source.assembly,
    source.document,
    data.version,
    PAGE_MAP_LOCALE,
    await loadBrand(),
    { pageTags: true },
  );
  // Asked again once the render slot is free: a package build that held it
  // may have stored this very map meanwhile.
  const { pages, skipped } = await renderPdfBatch(
    [definition],
    await loadPdfFonts(),
    undefined,
    { pages: true, stillNeeded: async () => !(await isCurrent()) },
  );
  if (skipped) {
    forgetQueuedPages(target);
    return;
  }
  if (!pages?.[0]) return;
  await storeDocumentPages(
    source.assembly,
    source.document,
    data.version,
    PAGE_MAP_LOCALE,
    order,
    pages[0],
  );
  forgetQueuedPages(target);
  logInfo("document-pages.job", {
    documentId: document.id,
    version: data.version,
    blocks: order.length,
    pages: pages[0].total,
    ms: Date.now() - started,
  });
}
