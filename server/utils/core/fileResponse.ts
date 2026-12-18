import { stat } from "node:fs/promises";
import {
  getRequestHeader,
  sendNoContent,
  setResponseHeaders,
  type H3Event,
} from "h3";
import { sendFileRange } from "./byteRange";
import {
  etagMatches,
  fileEtag,
  REVALIDATED_FILE_CACHE_CONTROL,
} from "./fileValidators";
import { notFound } from "./http";

/**
 * How the routes that serve a stored file answer (ARQ-43): the cache policy
 * by name, the download name, and the whole answer of a stored PDF.
 *
 * Cache policies, the values each kind of file has always had:
 *
 * - `revalidated`: kept privately and asked about every time, with an ETag
 *   (the uploaded PDFs: documents, signed actas, convocatorias). Each request
 *   goes through the access checks; an unchanged file answers 304.
 * - `immutable`: the name changes with the content (account photos, the
 *   seating view's logos), so a year without asking.
 * - `day`: a photo of the seating view, a day: the retention deletes it 30
 *   days after the assembly closed, and a browser must stop showing it soon
 *   after (seating/retention.ts).
 * - `hour`: the images of a text, an hour: an image never changes under its
 *   id, but who may see it can.
 * - `noStore`: personal or temporary (a PDF prepared for signing, a package
 *   download).
 */
export const FILE_CACHE = {
  revalidated: REVALIDATED_FILE_CACHE_CONTROL,
  immutable: "private, max-age=31536000, immutable",
  day: "private, max-age=86400",
  hour: "private, max-age=3600",
  noStore: "private, no-store",
} as const;

/**
 * A file's name as Content-Disposition writes it (RFC 6266), one rule for
 * every route that names a file, inline or as a download (ARQ-43, owner's
 * decision of 2026-12-16): a plain ASCII `filename` for old clients («ª»
 * and «º» folded to a and o and accents dropped (NFKD), anything else
 * non-ASCII, `"` and `\` left out; `fallback` when nothing is left before
 * the extension) and the real name in UTF-8 as `filename*`, with `'()*`
 * escaped as RFC 5987 asks. «Acta 80.ª AGO.pdf» reads «Acta 80.a AGO.pdf».
 */
function contentDisposition(
  type: "inline" | "attachment",
  name: string,
  fallback: string,
): string {
  const ascii = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/["\\]/g, "")
    .trim();
  const extension = /\.[a-z0-9]+$/i.exec(ascii)?.[0];
  const named = /[a-z0-9]/i.test(ascii.replace(/\.[a-z0-9]+$/i, ""));
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  // The fallback keeps the real file's extension, so a PDF whose name has
  // no ASCII left is never offered as «documentacion.zip».
  const unnamed = extension
    ? fallback.replace(/\.[a-z0-9]+$/i, "") + extension
    : fallback;
  return `${type}; filename="${named ? ascii : unnamed}"; filename*=UTF-8''${encoded}`;
}

/** Content-Disposition `inline` of a stored PDF (contentDisposition). */
export function inlineDisposition(
  name: string,
  fallback = "documento.pdf",
): string {
  return contentDisposition("inline", name, fallback);
}

/** Content-Disposition `attachment` of a download (contentDisposition). */
export function attachmentDisposition(
  filename: string,
  fallback = "documentacion.zip",
): string {
  return contentDisposition("attachment", filename, fallback);
}

/**
 * Content-Disposition `attachment` of an exported PDF
 * (`GET /api/exports/[jobId]/download`): the name buildExportFilename made
 * (export/storage.ts: lowercase ASCII, digits and `-`, then `.pdf`), as
 * every download names its file (contentDisposition), so its `filename*`
 * is the same name. The export sends no Cache-Control and no validators.
 */
export function exportDisposition(filename: string): string {
  return attachmentDisposition(filename, "documento.pdf");
}

/**
 * Answers with an uploaded PDF once the handler has decided the reader may
 * have it: 404 (`notFoundMessage`) when it is not a file on disk, the
 * revalidated cache with its ETag, 304 when the browser holds it unchanged,
 * else the PDF inline under `name`, whole or the part a `Range` asks for.
 */
export async function sendStoredPdf(
  event: H3Event,
  options: { filePath: string; name: string; notFoundMessage: string },
) {
  const fileStat = await stat(options.filePath).catch(() => null);
  if (!fileStat?.isFile()) notFound(options.notFoundMessage);

  // Kept by the browser and asked about each time, after the handler's
  // checks: a PDF it already holds answers 304 instead of being sent again.
  const etag = fileEtag(fileStat);
  setResponseHeaders(event, {
    "Cache-Control": FILE_CACHE.revalidated,
    ETag: etag,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
  });
  if (etagMatches(getRequestHeader(event, "if-none-match"), etag)) {
    return sendNoContent(event, 304);
  }

  setResponseHeaders(event, {
    "Content-Type": "application/pdf",
    "Content-Disposition": inlineDisposition(options.name),
  });

  // pdf.js asks a long PDF in parts (`rangeChunkSize`): the pages it
  // draws first come before the rest of the file.
  return sendFileRange(event, options.filePath, fileStat.size, etag);
}
