/**
 * The amendment detail on a narrow screen as one entry of the browser's
 * history (UXM-7, user's decision of 2026-12-09). Opened from the document
 * page, it pushes `?enmienda=<id>` with this page's mark in `history.state`,
 * so Back closes the slideover and leaves the list where it was. «Anterior»,
 * «Siguiente» and the links between amendments replace it inside that entry
 * (the router keeps the mark), and closing the detail any other way goes
 * back out of the entry. A detail opened from a link, or on a wide screen,
 * keeps replacing, and closing it never leaves the page.
 */

/** The key of `history.state` that marks the detail's entry. */
export const DETAIL_ENTRY_STATE = "amendmentDetail";

/** Whether this history entry is the detail's, pushed by the page at `path`. */
export function ownsDetailEntry(state: unknown, path: string): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    (state as Record<string, unknown>)[DETAIL_ENTRY_STATE] === path
  );
}

/** What the page does to the address as the open amendment changes. */
export type DetailEntryWrite = "none" | "push" | "replace" | "back";

export interface DetailEntryInput {
  /** The amendment open now, or null when the detail is closed. */
  id: string | null;
  /** The one open before, or null when it was closed. */
  previous: string | null;
  /** The `?enmienda` in the address. */
  current: string | null;
  /** The current entry carries this page's mark. */
  owned: boolean;
  /** The detail opens in a slideover. */
  narrow: boolean;
}

/**
 * Push opens the detail's entry (closed to open, on a narrow screen, from
 * an entry not marked yet); back leaves it as the detail closes; replace
 * keeps the address in step otherwise; none when it already says so.
 */
export function detailEntryWrite(input: DetailEntryInput): DetailEntryWrite {
  if (input.current === input.id) return "none";
  if (input.id === null) return input.owned ? "back" : "replace";
  if (input.previous === null && input.narrow && !input.owned) return "push";
  return "replace";
}
