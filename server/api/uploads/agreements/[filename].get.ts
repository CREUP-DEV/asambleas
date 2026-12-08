import { notFound } from "../../../utils/core/http";
import {
  createError,
  defineEventHandler,
  getRequestHeader,
  getRouterParam,
  sendNoContent,
  setResponseHeaders,
} from "h3";
import { eq } from "drizzle-orm";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { db } from "../../../db";
import {
  agreementRecordSignings,
  assemblies,
  documents,
} from "../../../db/schema";
import {
  etagMatches,
  fileEtag,
  REVALIDATED_FILE_CACHE_CONTROL,
} from "../../../utils/core/fileValidators";
import { sendFileRange } from "../../../utils/core/byteRange";
import { getUploadDir } from "../../../utils/core/uploadPaths";
import { requireActor } from "../../../utils/domain/actor";
import {
  AGREEMENTS_URL_PREFIX,
  hasSigning,
} from "../../../utils/domain/agreementsSignedFile";
import { signedTextVersionId } from "../../../utils/domain/signedText";
import {
  cleanFileName,
  STORED_PDF_NAME,
} from "../../../utils/domain/documents";
import { withCoProponentIds } from "../../../utils/domain/presenters";
import {
  canSeeAssembly,
  canSeeDocument,
} from "../../../utils/domain/visibility";

const NOT_FOUND_MESSAGE = "Archivo no encontrado";

/** RFC 6266 header with an ASCII fallback and the UTF-8 name. */
function contentDisposition(name: string): string {
  const ascii = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\]/g, "_");
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Serves the signed PDF of a document (documentSigning.ts) or of the acta
 * de acuerdos (agreementsSigning.ts) to whoever sees that document, while
 * it signs the text in force, in parts when asked (`Range`, as the other
 * PDFs; a bucket of its own, `PDF_FILE_RATE_LIMIT`). Files no signing
 * points to answer 404.
 */
export default defineEventHandler(async (event) => {
  const actor = await requireActor(event);

  const filename = getRouterParam(event, "filename");
  if (!filename || !STORED_PDF_NAME.test(filename)) {
    throw createError({ statusCode: 400, message: "Archivo no válido" });
  }

  const [row] = await db
    .select({
      id: documents.id,
      status: documents.status,
      format: documents.format,
      generated: documents.generated,
      signed: documents.signed,
      proponentMemberId: documents.proponentMemberId,
      submittedByUserId: documents.submittedByUserId,
      consolidatedVersionId: documents.consolidatedVersionId,
      baseVersionId: documents.baseVersionId,
      voted: documents.voted,
      assemblyStatus: assemblies.status,
      fileName: agreementRecordSignings.signedFileName,
      signedVersionId: agreementRecordSignings.signedVersionId,
    })
    .from(agreementRecordSignings)
    .innerJoin(documents, eq(documents.id, agreementRecordSignings.documentId))
    .innerJoin(assemblies, eq(assemblies.id, documents.assemblyId))
    .where(
      eq(
        agreementRecordSignings.signedFileUrl,
        `${AGREEMENTS_URL_PREFIX}${filename}`,
      ),
    )
    .limit(1);

  // A document no longer signed never serves a signed PDF left from before
  // (updateDocument voids it since 2026-12-06).
  if (
    !row ||
    !hasSigning(row) ||
    row.signedVersionId !== signedTextVersionId(row) ||
    !canSeeAssembly(actor, { status: row.assemblyStatus }) ||
    !canSeeDocument(actor, (await withCoProponentIds([row]))[0]!)
  ) {
    notFound(NOT_FOUND_MESSAGE);
  }

  const filePath = join(getUploadDir(), filename);
  const fileStat = await stat(filePath).catch(() => null);
  if (!fileStat?.isFile()) notFound(NOT_FOUND_MESSAGE);

  // Kept by the browser and asked about each time, after the checks above:
  // a PDF it already holds answers 304 instead of being sent again.
  const etag = fileEtag(fileStat);
  setResponseHeaders(event, {
    "Cache-Control": REVALIDATED_FILE_CACHE_CONTROL,
    ETag: etag,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
  });
  if (etagMatches(getRequestHeader(event, "if-none-match"), etag)) {
    return sendNoContent(event, 304);
  }

  setResponseHeaders(event, {
    "Content-Type": "application/pdf",
    "Content-Disposition": contentDisposition(
      cleanFileName(row.fileName ?? "", filename),
    ),
  });

  return sendFileRange(event, filePath, fileStat.size, etag);
});
