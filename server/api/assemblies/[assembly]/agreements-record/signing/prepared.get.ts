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
import { createAppTranslator } from "../../../../../utils/export/labels";
import { requireRecordManager } from "../../../../../utils/domain/agreementsRecord";
import { preparedRecordFile } from "../../../../../utils/domain/agreementsSigning";
import { attachmentDisposition } from "../../../../../utils/export/package/http";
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
function preparedFileSuffix(event: Parameters<typeof getQuery>[0]): string {
  return createAppTranslator(toLocaleCode(getQuery(event).locale))(
    "documentSigning.preparedFileSuffix",
  );
}

export default defineEventHandler(async (event) => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireRecordManager(actor);
  const file = await preparedRecordFile(
    actor,
    assembly,
    preparedFileSuffix(event),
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
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  return sendReadStream(event, createReadStream(file.path));
});
