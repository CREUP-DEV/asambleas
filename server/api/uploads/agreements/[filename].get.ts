import { notFound } from "../../../utils/core/http";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { eq } from "drizzle-orm";
import { join } from "node:path";
import { db } from "../../../db";
import {
  agreementRecordSignings,
  assemblies,
  documents,
} from "../../../db/schema";
import { sendStoredPdf } from "../../../utils/core/fileResponse";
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
import { withCoPresenterIds } from "../../../utils/domain/presenters";
import {
  canSeeAssembly,
  canSeeDocument,
} from "../../../utils/domain/visibility";

const NOT_FOUND_MESSAGE = "Archivo no encontrado";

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
    !canSeeDocument(actor, (await withCoPresenterIds(db, [row]))[0]!)
  ) {
    notFound(NOT_FOUND_MESSAGE);
  }

  return sendStoredPdf(event, {
    filePath: join(getUploadDir(), filename),
    name: cleanFileName(row.fileName ?? "", filename),
    notFoundMessage: NOT_FOUND_MESSAGE,
  });
});
