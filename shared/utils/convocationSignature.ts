/**
 * The line above the signature of the generated convocatoria (DOC-5). It
 * used to be «{location}, a {date}.» with the assembly's venue, so an AGET
 * held online read «Telemática, a 30 de septiembre de 2026.»: the venue is
 * where the assembly meets, not where the Secretaría signs. The place of
 * signature is not stored anywhere, so from DATE_ONLY_SIGNATURE_FROM the
 * line carries the date alone («A 30 de septiembre de 2026.»); a
 * convocatoria dated before keeps the line it was issued with, so the
 * closed 80.ª AGO and any convocatoria already sent read as they did.
 * Shared by the page (ConvocationSheet) and the PDF of the package.
 */

/** Convocatorias dated from this instant (Madrid midnight) carry the date alone. */
export const DATE_ONLY_SIGNATURE_FROM = "2026-12-13T00:00:00+01:00";

export type ConvocationSignatureLine =
  | { key: "convocation.signedAt"; params: { location: string; date: string } }
  | { key: "convocation.signedOn"; params: { date: string } };

/**
 * The key and parameters of the line, for a convocatoria dated
 * `convocationAt` (the `convocation` milestone), with `date` already
 * formatted for the reader's locale.
 */
export function convocationSignatureLine(
  convocationAt: string | Date,
  location: string,
  date: string,
): ConvocationSignatureLine {
  const at = new Date(convocationAt).getTime();
  return at < new Date(DATE_ONLY_SIGNATURE_FROM).getTime()
    ? { key: "convocation.signedAt", params: { location, date } }
    : { key: "convocation.signedOn", params: { date } };
}
