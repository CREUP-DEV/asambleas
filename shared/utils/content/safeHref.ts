/**
 * Whether a link may be drawn or kept: http, https and mailto only. A module
 * of its own, so the schemas, the editor's conversion and the server read it
 * without render.ts, which brings the formulas and Temml (some 68 KB gz) into
 * every page that validates content.
 */
export function isSafeHref(href: string | undefined): href is string {
  return Boolean(href && /^(https?:|mailto:)/i.test(href.trim()));
}
