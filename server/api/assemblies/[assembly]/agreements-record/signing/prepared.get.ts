import { sendReadStream } from "../../../../../utils/core/http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import {
  createError,
  defineEventHandler,
  getQuery,
  setResponseHeaders,
} from "h3";
import { toLocaleCode } from "~~/shared/constants/locales";
import {
  createAppTranslator,
  loadExportLabels,
} from "../../../../../utils/export/labels";
import { requireRecordManager } from "../../../../../utils/domain/agreementsRecord";
import { preparedRecordFile } from "../../../../../utils/domain/agreementsSigning";
import {
  attachmentDisposition,
  FILE_CACHE,
} from "../../../../../utils/core/fileResponse";
import { resolveAssemblyRoute } from "../../../../../utils/domain/assemblyRoute";

/**
 * The acta de acuerdos prepared to sign (Secretaría only): downloaded to
 * sign it outside the platform, or read by the page to sign it with
 * AutoFirma.
 */
/**
 * The file name's «(para firmar)» in the language of the page that asks
 * (`?locale=`); the PDF itself is always Spanish.
 */
async function preparedFileSuffix(
  event: Parameters<typeof getQuery>[0],
): Promise<string> {
  const locale = toLocaleCode(getQuery(event).locale);
  await loadExportLabels(locale);
  return createAppTranslator(locale)("documentSigning.preparedFileSuffix");
}

export default defineEventHandler(async (event) => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireRecordManager(actor);
  const file = await preparedRecordFile(
    actor,
    assembly,
    await preparedFileSuffix(event),
  );
  const fileStat = await stat(file.path).catch(() => null);
  if (!fileStat?.isFile()) {
    throw createError({
      statusCode: 404,
      message: "No hay ningún acta preparada para firmar",
    });
  }
  setResponseHeaders(event, {
    "Content-Type": "application/pdf",
    "Content-Disposition": attachmentDisposition(file.filename),
    "Content-Length": String(fileStat.size),
    "Cache-Control": FILE_CACHE.noStore,
    "X-Content-Type-Options": "nosniff",
  });
  return sendReadStream(event, createReadStream(file.path));
});
