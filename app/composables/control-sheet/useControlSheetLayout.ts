import { scrollParentOf } from "~/utils/scrollAnchor";
import { prefersReducedMotion } from "~/utils/motion";

/**
 * Where the control sheet's rows are on the screen: the heading above the
 * tabs and the sticky tabs (template refs `tabsAnchor` and `tabsBar`), the
 * hub's scroll area the sheet scrolls in, and the rows of the list on show.
 * Reads the DOM only when asked; registers nothing.
 */
export function useControlSheetLayout() {
  /**
   * The tabs stick to the top while the page scrolls (user's decision of
   * 2026-11-19). Changing tab from there brings the page back to its top,
   * not to wherever the last tab was left; with the tabs in their place it
   * stays put. `tabsAnchor` is the heading just above them.
   */
  const tabsAnchor = ref<HTMLElement | null>(null);
  const tabsBar = ref<HTMLElement | null>(null);

  /** The scroll area: the hub's panel body, not the window. */
  function scrollArea(): HTMLElement | null {
    return tabsAnchor.value ? scrollParentOf(tabsAnchor.value) : null;
  }

  /** The bottom of the sticky tabs, where a row starts being in view. */
  function barBottom(): number {
    return tabsBar.value?.getBoundingClientRect().bottom ?? 0;
  }

  /** Each row of the list shown (the table or the cards), in page order. */
  function rowBoxes(): { id: string; top: number; bottom: number }[] {
    if (!import.meta.client) return [];
    return [...document.querySelectorAll<HTMLElement>("[data-sheet-row]")]
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => {
        const box = element.getBoundingClientRect();
        return {
          id: element.dataset.sheetRow ?? "",
          top: box.top,
          bottom: box.bottom,
        };
      });
  }

  function scrollToTabs(): void {
    if (!import.meta.client) return;
    void nextTick(() => {
      const anchor = tabsAnchor.value;
      const bar = tabsBar.value;
      if (!anchor || !bar) return;
      // In their place they sit one gap (1.5rem) under the heading.
      const gap =
        bar.getBoundingClientRect().top - anchor.getBoundingClientRect().bottom;
      if (gap <= 25) return;
      // The heading to the very top, by hand: scrollIntoView would stop it
      // under the area's scroll padding (padUnderTabs).
      const area = scrollArea();
      if (!area) return;
      area.scrollTop +=
        anchor.getBoundingClientRect().top - area.getBoundingClientRect().top;
    });
  }

  /** A row as the list on show has it (the table and the cards are both in
   * the page; one of them shows). */
  function shownRow(id: string): HTMLElement | null {
    return (
      [
        ...document.querySelectorAll<HTMLElement>(
          `[data-sheet-row="${CSS.escape(id)}"]`,
        ),
      ].find((element) => element.getClientRects().length > 0) ?? null
    );
  }

  /** Whether a row shows between the sticky tabs and the bottom of the area. */
  function rowInView(row: HTMLElement): boolean {
    const area = scrollArea();
    if (!area) return true;
    const box = row.getBoundingClientRect();
    return (
      box.top >= barBottom() &&
      box.bottom <= area.getBoundingClientRect().bottom
    );
  }

  /**
   * Brings a row to the middle of the list: smoothly when the debate moves,
   * at once (`auto`) when the sheet opens or the row has just arrived, since
   * a smooth scroll is aimed before the rows finish growing (E-089). At once,
   * it looks again on the next frame and goes there once more if the row
   * has moved out of view meanwhile.
   */
  function scrollToRow(
    id: string,
    behavior: "smooth" | "auto" = "smooth",
  ): void {
    if (!import.meta.client) return;
    void nextTick(() => {
      const row = shownRow(id);
      if (!row) return;
      const smooth = behavior === "smooth" && !prefersReducedMotion();
      row.scrollIntoView({
        block: "center",
        behavior: smooth ? "smooth" : "auto",
      });
      if (smooth) return;
      requestAnimationFrame(() => {
        const again = shownRow(id);
        if (again && !rowInView(again)) {
          again.scrollIntoView({ block: "center" });
        }
      });
    });
  }

  return {
    tabsAnchor,
    tabsBar,
    scrollArea,
    barBottom,
    rowBoxes,
    scrollToTabs,
    shownRow,
    rowInView,
    scrollToRow,
  };
}
