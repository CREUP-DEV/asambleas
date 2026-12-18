/**
 * The ring on the amendment in focus (ContentView's `focus`, `cx-focus` in
 * main.css), put on the text already drawn instead of written into its
 * HTML: moving the focus (j/k in the session's queue, a click on the
 * consolidated text) then toggles a class on a few fragments, never renders
 * and decorates the whole text again (MES-5).
 */

export const FOCUS_CLASS = "cx-focus";

/**
 * What takes the ring: an amendment's fragments (provenance, insertions,
 * removals, changes of format and the words of a format note), as the render
 * marked them; never a block added or removed whole (its border says it) nor
 * the code after a fragment, which ContentView also tags with the amendment.
 */
const FRAGMENT = ":not([data-block-id]):not(.cx-ref)";

/** A value inside a CSS attribute selector's double quotes. */
function cssString(value: string): string {
  return value.replace(/["\\]/g, "\\$&").replace(/\n/g, "\\a ");
}

/** The selector of an amendment's fragments. */
export function focusSelector(amendmentId: string): string {
  return `[data-amendment-id="${cssString(amendmentId)}"]${FRAGMENT}`;
}

/** Rings the fragments of `focus` in the drawn text, and no others. */
export function applyAmendmentFocus(
  root: ParentNode,
  focus: string | null | undefined,
): void {
  root.querySelectorAll(`.${FOCUS_CLASS}`).forEach((element) => {
    element.classList.remove(FOCUS_CLASS);
  });
  if (!focus) return;
  root.querySelectorAll(focusSelector(focus)).forEach((element) => {
    element.classList.add(FOCUS_CLASS);
  });
}
