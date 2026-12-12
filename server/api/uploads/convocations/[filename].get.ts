import { notFound } from "../../../utils/core/http";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { eq } from "drizzle-orm";
import { join } from "node:path";
import { db } from "../../../db";
import { assemblies } from "../../../db/schema";
import { sendStoredPdf } from "../../../utils/core/fileResponse";
import { getUploadDir } from "../../../utils/core/uploadPaths";
import { requireActor } from "../../../utils/domain/actor";
import { CONVOCATION_URL_PREFIX } from "../../../utils/domain/convocation";
import {
  cleanFileName,
  STORED_PDF_NAME,
} from "../../../utils/domain/documents";
import { canSeeAssembly } from "../../../utils/domain/visibility";

const NOT_FOUND_MESSAGE = "Convocatoria no encontrada";

/**
 * Serves the signed convocatoria of an assembly to whoever sees that
 * assembly (a draft one only to managers). Files no assembly points to
 * answer 404.
 */
export default defineEventHandler(async (event) => {
  const actor = await requireActor(event);

  const filename = getRouterParam(event, "filename");
  if (!filename || !STORED_PDF_NAME.test(filename)) {
    throw createError({ statusCode: 400, message: "Archivo no válido" });
  }

  const [row] = await db
    .select({
      status: assemblies.status,
      fileName: assemblies.convocationFileName,
    })
    .from(assemblies)
    .where(
      eq(assemblies.convocationFileUrl, `${CONVOCATION_URL_PREFIX}${filename}`),
    )
    .limit(1);

  if (!row || !canSeeAssembly(actor, { status: row.status }))
    notFound(NOT_FOUND_MESSAGE);

  return sendStoredPdf(event, {
    filePath: join(getUploadDir(), filename),
    name: cleanFileName(row.fileName ?? "", filename),
    notFoundMessage: NOT_FOUND_MESSAGE,
  });
});
