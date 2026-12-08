/**
 * A dialog opened from a menu item (a «Más» or «⋯» of `UDropdownMenu`)
 * gives the focus back, when it closes, to what was focused when it
 * opened: that item, which is gone with the menu, so the focus fell to the
 * page's body and a keyboard reader started over from the top (E-026,
 * ACC-4). These helpers find the button that opened the menu while it is
 * still open, and hand the focus to it as the dialog closes
 * (`useMenuDialogFocus`).
 */

/** What these helpers read of the DOM, so tests can pass a light one. */
type MenuDocument = Pick<Document, "activeElement" | "querySelector"> & {
  getElementById(id: string): Element | null;
};

/** At most this many nested menus are walked up (a submenu's submenu). */
const MAX_MENU_DEPTH = 5;

/**
 * The button that opened the menu holding `element`, walking up from a
 * submenu, whose trigger is itself an item of its parent menu, to the
 * trigger outside every menu. Reka labels each menu's content with its
 * trigger (`aria-labelledby`). Null when `element` is in no menu.
 */
export function menuTriggerOf(
  element: Element | null,
  document: Pick<MenuDocument, "getElementById">,
): HTMLElement | null {
  let node = element;
  for (let depth = 0; node && depth < MAX_MENU_DEPTH; depth++) {
    const menu = node.closest('[role="menu"]');
    if (!menu) return node === element ? null : (node as HTMLElement);
    const id = menu.getAttribute("aria-labelledby");
    node = id ? document.getElementById(id) : null;
  }
  return null;
}

/** A menu's own button, never an item that opens a submenu. */
const MENU_BUTTON = '[aria-haspopup="menu"]:not([role="menuitem"])';

/**
 * The button of the menu open now, or just closed: the one holding the
 * focus (a menu item, as it is selected), the menu button itself when the
 * menu already gave it the focus back, else the expanded menu button. Null
 * when no menu is open.
 */
export function openMenuTrigger(document: MenuDocument): HTMLElement | null {
  const active = document.activeElement;
  if (active?.matches(MENU_BUTTON)) return active as HTMLElement;
  return (
    menuTriggerOf(active, document) ??
    document.querySelector<HTMLElement>(`${MENU_BUTTON}[aria-expanded="true"]`)
  );
}

/**
 * Hands the focus to `element` as a dialog closes (reka's
 * `onCloseAutoFocus`), when it is still on the page; otherwise the dialog
 * does as usual. True when it did.
 */
export function focusOnClose(
  event: Pick<Event, "preventDefault">,
  element: HTMLElement | null | undefined,
): boolean {
  if (!element?.isConnected) return false;
  event.preventDefault();
  element.focus();
  return true;
}
