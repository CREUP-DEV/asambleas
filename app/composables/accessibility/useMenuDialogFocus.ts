import type { WatchSource } from "vue";
import { focusOnClose, openMenuTrigger } from "./menuDialogFocus";

type FocusTarget = () => HTMLElement | null | undefined;

/**
 * Gives the focus back to the «Más» or «⋯» button a dialog was opened from
 * (E-026, ACC-4; see `menuDialogFocus.ts`). Pass `content` to the dialog
 * (`:content="content"` on a `UModal` or `USlideover`), and either `open`,
 * the dialog's open state (read the moment it turns true, while the menu
 * is still open), or call `remember()` as the menu item opens the dialog.
 *
 * When that button is gone by the time the dialog closes (its card moved
 * or changed), the focus goes to `fallback` (`remember`'s own, else the
 * option's), such as the console's amendment card; with neither, the
 * dialog does as usual. A dialog not opened from a menu is left alone.
 */
export function useMenuDialogFocus(
  options: { open?: WatchSource<boolean>; fallback?: FocusTarget } = {},
) {
  let trigger: HTMLElement | null = null;
  let fallback: FocusTarget | undefined;

  /** Notes the menu button open now (none: the dialog does as usual). */
  function remember(ownFallback?: FocusTarget): void {
    if (!import.meta.client) return;
    trigger = openMenuTrigger(window.document);
    fallback = ownFallback ?? options.fallback;
  }

  if (options.open) {
    // Synchronously: the item's select handler opens the dialog while the
    // menu, and the focus on its item, are still there.
    watch(
      options.open,
      (open) => {
        if (open) remember();
      },
      { flush: "sync" },
    );
  }

  const content = {
    onCloseAutoFocus: (event: Event) => {
      const button = trigger;
      const other = fallback;
      trigger = null;
      fallback = undefined;
      if (!button) return;
      if (!focusOnClose(event, button)) focusOnClose(event, other?.());
    },
  };

  return { remember, content };
}
