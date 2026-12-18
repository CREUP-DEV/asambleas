import { notFound } from "../../../utils/core/http";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { and, eq, isNotNull } from "drizzle-orm";
import { join } from "node:path";
import { db } from "../../../db";
import { assemblies, documentFiles, documents } from "../../../db/schema";
import { sendStoredPdf } from "../../../utils/core/fileResponse";
import { getUploadDir } from "../../../utils/core/uploadPaths";
import { canManageDocuments, requireActor } from "../../../utils/domain/actor";
import { withCoPresenterIds } from "../../../utils/domain/presenters";
import {
  canSeeAssembly,
  canSeeDocument,
} from "../../../utils/domain/visibility";
import {
  cleanFileName,
  PDF_URL_PREFIX,
  STORED_PDF_NAME,
} from "../../../utils/domain/documents";

const NOT_FOUND_MESSAGE = "Documento no encontrado";

const DOCUMENT_COLUMNS = {
  id: documents.id,
  status: documents.status,
  format: documents.format,
  proponentMemberId: documents.proponentMemberId,
  submittedByUserId: documents.submittedByUserId,
  assemblyStatus: assemblies.status,
};

/**
 * Serves the PDF of a `file` document to whoever can see that document, and
 * a PDF it replaced once published (`document_files.replacedAt`) only to
 * document managers who can see it. Files nobody points to answer 404.
 */
export default defineEventHandler(async (event) => {
  const actor = await requireActor(event);

  const filename = getRouterParam(event, "filename");
  if (!filename || !STORED_PDF_NAME.test(filename)) {
    throw createError({ statusCode: 400, message: "Archivo no válido" });
  }

  const [current] = await db
    .select({ ...DOCUMENT_COLUMNS, fileName: documents.fileName })
    .from(documents)
    .innerJoin(assemblies, eq(assemblies.id, documents.assemblyId))
    .where(eq(documents.fileUrl, `${PDF_URL_PREFIX}${filename}`))
    .limit(1);
  const [replaced] = current
    ? []
    : canManageDocuments(actor)
      ? await db
          .select({ ...DOCUMENT_COLUMNS, fileName: documentFiles.fileName })
          .from(documentFiles)
          .innerJoin(documents, eq(documents.id, documentFiles.documentId))
          .innerJoin(assemblies, eq(assemblies.id, documents.assemblyId))
          .where(
            and(
              eq(documentFiles.storedName, filename),
              isNotNull(documentFiles.replacedAt),
            ),
          )
          .limit(1)
      : [];
  const row = current ?? replaced;

  if (
    !row ||
    row.format !== "file" ||
    !canSeeAssembly(actor, { status: row.assemblyStatus }) ||
    // Co-presenters see a draft like its main presenter.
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
