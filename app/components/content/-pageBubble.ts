/**
 * Whether ContentView's page bubble («3 de 37») may show (M-136): only
 * where the page asks for it (`enabled`; a reader that already floats
 * «Página X de N» does not) and with a fine pointer that hovers, which is
 * where a scroll bar shows for it to follow. On a phone the bubble only
 * covered the end of the lines being read. Pure, so it is tested without
 * a browser.
 */
export function pageBubbleAllowed(
  enabled: boolean,
  matchMedia: ((query: string) => { matches: boolean }) | undefined,
): boolean {
  if (!enabled || !matchMedia) return false;
  return matchMedia("(hover: hover) and (pointer: fine)").matches;
}
