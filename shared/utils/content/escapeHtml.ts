/**
 * Escapes text for HTML: the five characters that could open a tag, an
 * entity or an attribute. One copy for every HTML the platform writes
 * (render.ts, the formulas' fallback in formula.ts and the emails), so a
 * fix reaches them all (ARQ-33). A module with no imports, like
 * safeHref.ts, so nothing that escapes pulls in a renderer.
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
