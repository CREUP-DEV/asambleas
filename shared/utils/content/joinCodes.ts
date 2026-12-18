import { toIntlLocale } from "../dates";

/**
 * «E3 y E5», «E3, E5 and E7»: amendment codes joined as the language joins
 * a list (Intl.ListFormat, the Intl locale of an app or export locale, so
 * "val" joins in Valencian). The one join of codes (ARQ-33): the PDF's and
 * the package's notes of passages pending conciliation, the screens that
 * show them and the projection's transactional line. A browser without
 * Intl.ListFormat (before Safari 14.1) joins with «, ».
 */
export function joinCodes(codes: readonly string[], locale: string): string {
  if (typeof Intl === "undefined" || !("ListFormat" in Intl)) {
    return codes.join(", ");
  }
  return new Intl.ListFormat(toIntlLocale(locale), {
    style: "long",
    type: "conjunction",
  }).format(codes);
}
