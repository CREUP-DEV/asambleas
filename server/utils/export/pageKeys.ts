import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db";
import type { assemblies, documents } from "../../db/schema";
import { documentPageMaps } from "../../db/schema";
import type { DocumentPagesDto, PageMapDto } from "../../../shared/types/api";
import { isPublicDocumentStatus } from "../../../shared/utils/agendaSubmissions";
import { formatAssemblyOrdinal } from "../../../shared/utils/slug";
import { logWarn } from "../core/logger";
import {
  isSignedDocument,
  loadSignedRecordFile,
} from "../domain/agreementsSignedFile";
import { assemblySettings } from "../domain/documents";
import {
  loadPendingConciliation,
  loadVotes,
  toExportAssembly,
  toExportVote,
} from "./buildData";
import {
  exportLabelsFingerprint,
  loadExportLabels,
  type ExportLocale,
} from "./labels";
import { PACKAGE_RENDERER_VERSION, type PackageDocument } from "./package/plan";
import { pagesJobStartAfter, pagesRetryAfter } from "./package/prebuild";
import { pageLayoutKey, type PageLayoutInputs } from "./pageMap";
import type { ExportAssembly } from "./pdfBuilder";
import {
  DOCUMENT_PAGES_QUEUE_NAME,
  getExportQueue,
  type DocumentPagesJobData,
} from "./queue";

/**
 * What a reader's request for a text's pages reads (documentPages.ts): the
 * key a stored map is valid for, and the stored maps. Apart from the job
 * that renders a missing one, so `GET …/pages` never loads the PDF builder,
 * the fonts or MathJax: only types come from those modules (the export
 * worker loads them with its first job).
 */

/** Only the Spanish PDF is read: every interface shows its numbers. */
export const PAGE_MAP_LOCALE: ExportLocale = "es";

type DocumentRow = typeof documents.$inferSelect;
type AssemblyRow = typeof assemblies.$inferSelect;

export type PageVersion = "base" | "consolidated";
const VERSIONS: PageVersion[] = ["base", "consolidated"];

/** What a text's clean PDF reads of its document. */
export type CleanDocumentSource = Pick<
  PackageDocument,
  | "id"
  | "title"
  | "reference"
  | "kind"
  | "format"
  | "proponent"
  | "finalVote"
  | "pendingConciliation"
  | "baseVersionId"
  | "consolidatedVersionId"
  | "generated"
> & {
  /**
   * The text a signed PDF with the closing of its signing stands for
   * (signedClosingVersion), null or absent when none: its annexes come
   * after that closing, so their pages may lie one further on than in the
   * clean PDF and their marks are left out (cleanDocumentDefinition).
   */
  signedVersion?: PageVersion | null;
};

/**
 * Which text of a document an uploaded signed PDF with the closing of its
 * signing stands for (documentSigning.ts; the acta de acuerdos carries its
 * own closing, laid out alike in both PDFs): its text in force, or null
 * when it carries none.
 */
export function signedClosingVersion(
  document: Pick<
    CleanDocumentSource,
    "generated" | "baseVersionId" | "consolidatedVersionId"
  >,
  signed: boolean,
): PageVersion | null {
  if (!signed || document.generated) return null;
  return document.consolidatedVersionId ? "consolidated" : "base";
}

export function cleanDocumentVersionId(
  document: CleanDocumentSource,
  version: PageVersion,
): string | null {
  return version === "base"
    ? document.baseVersionId
    : document.consolidatedVersionId;
}

/** The key a map of this text's pages is valid for (pageLayoutKey). */
export function cleanDocumentPageKey(
  assembly: Pick<ExportAssembly, "number" | "type">,
  document: CleanDocumentSource,
  version: PageVersion,
  locale: ExportLocale,
): { versionId: string; key: string } | null {
  const versionId = cleanDocumentVersionId(document, version);
  if (!versionId) return null;
  const inputs: PageLayoutInputs = {
    locale,
    labels: exportLabelsFingerprint(locale),
    versionId,
    version,
    title: document.title,
    kind: document.kind,
    assembly: {
      // The label the PDF prints, so Spanish keys stay as they were.
      label: formatAssemblyOrdinal(assembly, locale),
      number: assembly.number,
      type: assembly.type,
    },
    finalVote: version === "consolidated" ? document.finalVote : null,
    pendingConciliation:
      version === "consolidated" ? (document.pendingConciliation ?? []) : [],
    signedClosing: document.signedVersion === version,
  };
  return { versionId, key: pageLayoutKey(inputs, PACKAGE_RENDERER_VERSION) };
}

/**
 * What a text's PDF is built from, as the package reads it, or null for a
 * document the package does not hold (not public, that is published or
 * postponed, or an uploaded PDF). The presenters are left out: the PDF's
 * layout does not depend on them.
 */
export async function pageSource(
  assembly: AssemblyRow,
  document: DocumentRow,
): Promise<{ assembly: ExportAssembly; document: CleanDocumentSource } | null> {
  if (
    !isPublicDocumentStatus(document.status) ||
    document.format !== "structured"
  ) {
    return null;
  }
  const [votes, pending, signed] = await Promise.all([
    loadVotes([document.finalVoteId]),
    loadPendingConciliation([document.consolidatedVersionId]),
    isSignedDocument(document) ? loadSignedRecordFile(document) : null,
  ]);
  const vote = document.finalVoteId ? votes.get(document.finalVoteId) : null;
  return {
    assembly: toExportAssembly(assembly),
    document: {
      id: document.id,
      title: document.title,
      reference: document.reference,
      kind: document.kind,
      format: document.format,
      proponent: null,
      finalVote: vote ? toExportVote(vote, assemblySettings(assembly)) : null,
      pendingConciliation: document.consolidatedVersionId
        ? (pending.get(document.consolidatedVersionId) ?? [])
        : [],
      baseVersionId: document.baseVersionId,
      consolidatedVersionId: document.consolidatedVersionId,
      generated: document.generated ?? null,
      signedVersion: signedClosingVersion(document, signed !== null),
    },
  };
}

/**
 * Jobs this process queued lately, by key: when (ms) and their `startAfter`
 * (seconds, undefined when they run at once or it is not known). A reader
 * polling asks once. A job that ends with the map current forgets its key
 * (forgetQueuedPages), so a map overwritten afterwards (a package build from
 * an older snapshot) is asked for again.
 */
const queued = new Map<string, { at: number; startAfter?: number }>();
/** How long a queued (or failed) job keeps the same request from queueing. */
const REQUEUE_AFTER_MS = 10 * 60 * 1000;

function queuedKey(target: { versionId: string; key: string }): string {
  return `${target.versionId}:${target.key}`;
}

/** Lets readers queue the job for this map again (the job has ended). */
export function forgetQueuedPages(target: {
  versionId: string;
  key: string;
}): void {
  queued.delete(queuedKey(target));
}

/**
 * Queues the job for a missing map unless this process did lately, and
 * answers the seconds a reader may wait before asking again (its
 * `retryAfter`, pagesRetryAfter).
 */
async function queuePages(
  documentId: string,
  version: PageVersion,
  key: string,
  assemblyStatus: string,
): Promise<number> {
  const now = Date.now();
  for (const [entry, { at }] of queued) {
    if (now - at > REQUEUE_AFTER_MS) queued.delete(entry);
  }
  const known = queued.get(key);
  if (known) return pagesRetryAfter(known.at, known.startAfter, now);
  // Where the package is built ahead, after its prebuild (prebuild.ts).
  const startAfter = pagesJobStartAfter(assemblyStatus);
  queued.set(key, { at: now, startAfter });
  try {
    const boss = await getExportQueue();
    const data: DocumentPagesJobData = { documentId, version };
    const id = await boss.send(DOCUMENT_PAGES_QUEUE_NAME, data, {
      singletonKey: key,
      ...(startAfter === undefined ? {} : { startAfter }),
    });
    // Null when a job of that key was already queued (another process, or
    // this one before a restart): when it runs is unknown, so the floor.
    if (id === null) queued.set(key, { at: now });
  } catch (error) {
    queued.set(key, { at: now });
    logWarn("document-pages.queue", {
      documentId,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
  const entry = queued.get(key);
  return pagesRetryAfter(now, entry?.startAfter, now);
}

/**
 * The pages of a document's texts for a reader who sees it (the route
 * checked it): a stored map only while its key matches the text as the PDF
 * would show it now. A missing one is queued and reads as `pending`, with
 * the seconds until the soonest of its jobs may run as `retryAfter`.
 */
export async function loadDocumentPages(
  assembly: AssemblyRow,
  document: DocumentRow,
): Promise<DocumentPagesDto> {
  const none: DocumentPagesDto = {
    base: null,
    consolidated: null,
    pending: false,
  };
  const source = await pageSource(assembly, document);
  if (!source) return none;
  await loadExportLabels(PAGE_MAP_LOCALE);
  const targets = VERSIONS.flatMap((version) => {
    const target = cleanDocumentPageKey(
      source.assembly,
      source.document,
      version,
      PAGE_MAP_LOCALE,
    );
    return target ? [{ version, ...target }] : [];
  });
  if (targets.length === 0) return none;
  const rows = await db
    .select()
    .from(documentPageMaps)
    .where(
      and(
        inArray(
          documentPageMaps.versionId,
          targets.map((target) => target.versionId),
        ),
        eq(documentPageMaps.locale, PAGE_MAP_LOCALE),
      ),
    );
  const result: DocumentPagesDto = { ...none };
  for (const target of targets) {
    const row = rows.find(
      (candidate) =>
        candidate.versionId === target.versionId &&
        candidate.layoutKey === target.key,
    );
    if (row) {
      const map: PageMapDto = {
        versionId: row.versionId,
        total: row.totalPages,
        starts: row.starts,
        // The key holds this too, so it always matches the map served.
        ...(source.document.signedVersion === target.version
          ? { annexesUnmapped: true }
          : {}),
      };
      result[target.version] = map;
    } else {
      result.pending = true;
      const retryAfter = await queuePages(
        document.id,
        target.version,
        queuedKey(target),
        assembly.status,
      );
      result.retryAfter = Math.min(result.retryAfter ?? retryAfter, retryAfter);
    }
  }
  return result;
}
