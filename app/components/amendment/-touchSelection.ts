/**
 * The text last selected with a finger in the published text
 * (AmendmentTextActions, M-051). A touch screen has no bar over the
 * selection (the system's own menu sits there), so the selection is kept
 * for «Más» and the notes' panel to act on: tapping either collapses it on
 * iOS before they run, so it is never dropped when the selection merely
 * collapses. Pure, so it is tested without a browser.
 *
 * - A new selection made with a finger or a pen replaces it; one made with
 *   a mouse or the keyboard drops it (their bar acts on that one).
 * - A tap inside the text drops it (whoever taps the text has moved on); a
 *   scroll does not, nor a tap anywhere else (the button that acts on it).
 * - Acting on it, or another document, drops it.
 */
export type TouchSelectionEvent<T> =
  | { kind: "selection"; selected: T | null; touch: boolean }
  | { kind: "tap-inside" }
  | { kind: "forget" };

export function nextTouchSelection<T>(
  current: T | null,
  event: TouchSelectionEvent<T>,
): T | null {
  switch (event.kind) {
    case "selection":
      if (!event.selected) return current;
      return event.touch ? event.selected : null;
    case "tap-inside":
    case "forget":
      return null;
  }
}

/** The text acted on, short enough for a menu's line: «las becas…». */
export function selectionExcerpt(text: string, max = 60): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max).trimEnd()}…`;
}
