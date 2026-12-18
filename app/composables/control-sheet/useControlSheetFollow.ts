import type { TabsItem } from "@nuxt/ui";
import type { Ref } from "vue";
import type { AssemblyDto, LiveStateDto } from "~~/shared/types/api";
import type { SheetQueryPatch } from "./-filters";
import { followWaitsForPanel, type GeneralSheetRow } from "./-model";
import {
  DOCUMENT_QUERY,
  STAY_TABS,
  TAB_QUERY,
  type SheetPanelSubject,
  type SheetTab,
} from "./-sheetView";

/** How long after the reader's own wheel, touch or key a scroll is theirs. */
const READER_SCROLL_WINDOW_MS = 800;
const SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

/**
 * «Seguir el debate»: the sheet opens what the Mesa has on screen and
 * brings its row into view as the debate moves, until the reader leaves it
 * (another document, or scrolling the row in debate out of view). Also the
 * sticky tabs' scroll padding and the open tab kept in view in its strip.
 * `followHold` stops following while the sheet comes back to where it was
 * left (useControlSheetReturn).
 */
export function useControlSheetFollow(options: {
  assembly: Readonly<Ref<AssemblyDto | null>>;
  live: Readonly<Ref<LiveStateDto | null>>;
  follow: Ref<boolean>;
  tab: Readonly<Ref<SheetTab>>;
  tabItems: Readonly<Ref<TabsItem[]>>;
  tabQuery: (value: SheetTab) => SheetQueryPatch;
  debateDocument: Readonly<Ref<{ id: string; slug: string } | null>>;
  selectedDocument: Readonly<Ref<{ id: string } | null>>;
  documentOptions: Readonly<Ref<readonly { id: string; slug: string }[]>>;
  amendmentRows: Readonly<Ref<readonly unknown[]>>;
  shownGeneral: Readonly<Ref<GeneralSheetRow[]>>;
  membersById: Readonly<Ref<ReadonlyMap<string, unknown>>>;
  panelOpen: Readonly<Ref<boolean>>;
  panelSubject: Readonly<Ref<SheetPanelSubject | null>>;
  amendmentPanelDocumentId: Readonly<Ref<string | null>>;
  /** Set when following waits for an amendment's panel to close. */
  followWait: { waiting: boolean };
  tabsBar: Ref<HTMLElement | null>;
  scrollArea: () => HTMLElement | null;
  shownRow: (id: string) => HTMLElement | null;
  rowInView: (row: HTMLElement) => boolean;
  scrollToRow: (id: string, behavior?: "smooth" | "auto") => void;
}) {
  const {
    live,
    follow,
    tab,
    tabsBar,
    scrollArea,
    shownRow,
    rowInView,
    scrollToRow,
  } = options;
  const route = useRoute();
  const router = useRouter();

  /**
   * While the sheet comes back to where it was left, following the debate
   * moves nothing (unless the debate moved meanwhile).
   */
  const followHold = { held: false };

  /**
   * Opens what the Mesa has on screen: its amendment, or its item; in
   * «Enmiendas», the amendments of the document in debate if it has any the
   * reader sees. Never from «Turnos de palabra» or «Historial» (STAY_TABS)
   * unless the reader `asked`, turning following on there. Whether it went
   * anywhere: false when there was nothing to follow (nothing on screen, one
   * of those tabs, the document already shown) or it waits: while an
   * amendment's panel is open, another document waits until it closes
   * (followWaitsForPanel), so the panel never stays on a row the list no
   * longer holds. On opening the sheet (`opening`) it goes to the row at
   * once rather than smoothly (scrollToRow).
   */
  async function followDebate(
    asked = false,
    opening = false,
  ): Promise<boolean> {
    const behavior = opening ? "auto" : "smooth";
    const state = live.value;
    if (!follow.value || !state) return false;
    if (!asked && STAY_TABS.has(tab.value)) return false;
    // Coming back where the reader left it: the sheet stays there.
    if (followHold.held) return false;
    const waitsForPanel = (documentId: string) => {
      const waits = followWaitsForPanel(
        {
          open: options.panelOpen.value,
          kind: options.panelSubject.value?.kind ?? null,
        },
        options.amendmentPanelDocumentId.value,
        documentId,
      );
      if (waits) options.followWait.waiting = true;
      return waits;
    };
    if (state.amendmentId && state.documentId) {
      const document = options.documentOptions.value.find(
        (entry) => entry.id === state.documentId,
      );
      if (document) {
        if (waitsForPanel(document.id)) return false;
        await router.replace({
          query: {
            ...route.query,
            ...options.tabQuery("amendments"),
            [TAB_QUERY]: "enmiendas",
            [DOCUMENT_QUERY]: document.slug,
          },
        });
        scrollToRow(state.amendmentId, behavior);
        return true;
      }
    }
    const debated = options.debateDocument.value;
    if (tab.value === "amendments" && debated) {
      if (options.selectedDocument.value?.id === debated.id) return false;
      if (waitsForPanel(debated.id)) return false;
      await router.replace({
        query: { ...route.query, [DOCUMENT_QUERY]: debated.slug },
      });
      return true;
    }
    if (state.agendaItemId) {
      if (tab.value !== "general") {
        await router.replace({
          query: { ...route.query, ...options.tabQuery("general") },
        });
      }
      scrollToRow(state.agendaItemId, behavior);
      return true;
    }
    return false;
  }

  /**
   * The button in the tabs bar. Turned on from «Turnos de palabra» or
   * «Historial», it opens the debate there and then; the watch below would
   * leave the reader where they are.
   */
  function toggleFollow(): void {
    follow.value = !follow.value;
    if (follow.value && STAY_TABS.has(tab.value)) void followDebate(true);
  }

  // Only when what is on screen moves (or following is turned on), not on
  // every refetch of the live state.
  watch(
    [
      () => live.value?.agendaItemId,
      () => live.value?.documentId,
      () => live.value?.amendmentId,
      follow,
    ],
    () => void followDebate(),
  );
  // The session opening while the sheet is open turns following on.
  watch(
    () => options.assembly.value?.status,
    (status, previous) => {
      if (status === "in_session" && previous !== "in_session") {
        follow.value = true;
      }
    },
  );
  watch(
    () => options.amendmentRows.value.length,
    () => {
      if (followHold.held) return;
      if (follow.value && live.value?.amendmentId) {
        scrollToRow(live.value.amendmentId, "auto");
      }
    },
  );
  // «General» the same way (E-089): the item in debate turning up in the list
  // shown (a refetch, a filter let go) brings it into view, while the debate
  // stays on it; a debate that moves is followDebate's.
  watch(
    () => {
      const id = live.value?.agendaItemId ?? null;
      return {
        id,
        shown:
          id !== null &&
          options.shownGeneral.value.some((row) => row.id === id),
      };
    },
    (now, before) => {
      if (!now.id || !now.shown || now.id !== before.id || before.shown) return;
      if (followHold.held || !follow.value || tab.value !== "general") return;
      scrollToRow(now.id, "auto");
    },
  );
  // The members arrive after the sheet (useLazyFetch) and their tags change
  // the rows' height: the row in debate is looked for again if it has left
  // the view meanwhile.
  watch(
    () => options.membersById.value.size,
    () => {
      if (followHold.held || !follow.value || !import.meta.client) return;
      void nextTick(() => {
        const row = debatedRow();
        if (row && !rowInView(row)) row.scrollIntoView({ block: "center" });
      });
    },
  );

  /** The row in debate as the list on show has it, if it is in the page. */
  function debatedRow(): HTMLElement | null {
    const state = live.value;
    if (!state || !import.meta.client) return null;
    const id =
      tab.value === "amendments"
        ? (state.amendmentId ?? null)
        : tab.value === "general"
          ? state.agendaItemId
          : null;
    return id ? shownRow(id) : null;
  }

  /**
   * When the reader last moved the page themself (wheel, touch, keys, the
   * scrollbar): only their scrolling stops following, never the sheet's own
   * (following, coming back, a refetch).
   */
  let readerScrolledAt = 0;
  function noteReaderScroll(): void {
    readerScrolledAt = Date.now();
  }
  function noteScrollKey(event: KeyboardEvent): void {
    if (SCROLL_KEYS.has(event.key)) noteReaderScroll();
  }
  /** A press on the scroll area itself is its scrollbar, not a button in it. */
  function noteScrollbarPress(event: PointerEvent): void {
    if (event.target === scrollWatched) noteReaderScroll();
  }
  // Turning it on scrolls to the debate: that scroll is the sheet's own.
  watch(follow, (on) => {
    if (on) readerScrolledAt = 0;
  });
  function onSheetScroll(): void {
    if (!follow.value) return;
    if (Date.now() - readerScrolledAt > READER_SCROLL_WINDOW_MS) return;
    const row = debatedRow();
    const area = scrollArea();
    if (!row || !area) return;
    const box = row.getBoundingClientRect();
    const view = area.getBoundingClientRect();
    if (box.bottom <= view.top || box.top >= view.bottom) follow.value = false;
  }

  let scrollWatched: HTMLElement | null = null;
  onMounted(() => {
    void nextTick(() => {
      scrollWatched = scrollArea();
      if (!scrollWatched) return;
      scrollWatched.addEventListener("scroll", onSheetScroll, {
        passive: true,
      });
      scrollWatched.addEventListener("wheel", noteReaderScroll, {
        passive: true,
      });
      scrollWatched.addEventListener("touchmove", noteReaderScroll, {
        passive: true,
      });
      // The scrollbar: a press on the scroll area itself.
      scrollWatched.addEventListener("pointerdown", noteScrollbarPress);
      window.addEventListener("keydown", noteScrollKey);
      padUnderTabs();
    });
  });
  /**
   * The sticky tabs cover the top of the scroll area, so the area keeps that
   * much (and 8px more) as its scroll padding: the browser then stops what
   * takes the focus (Shift+Tab up the rows) and every scrollIntoView below
   * them, not under them (E-134). It follows the bar's height and goes with
   * the sheet, since the area is the hub's, shared by every section.
   */
  function padUnderTabs(): void {
    if (!scrollWatched) return;
    const bar = tabsBar.value;
    scrollWatched.style.scrollPaddingTop = bar
      ? `${bar.offsetHeight + 8}px`
      : "";
  }
  useResizeObserver(tabsBar, padUnderTabs);
  watch(tabsBar, padUnderTabs, { flush: "post" });
  /**
   * Below sm the tabs scroll sideways in their strip (M-085): the open one is
   * brought into it, centred, by the strip's own scroll alone, so the sheet
   * never moves and following the debate is not stopped. It runs again when a
   * tab changes size without the bar doing so (Raleway swapping in after the
   * first measure found no overflow), hence the observer on the triggers.
   */
  function revealActiveTab(): void {
    const list = tabsBar.value?.querySelector<HTMLElement>('[role="tablist"]');
    const active = list?.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]',
    );
    if (!list || !active || list.scrollWidth <= list.clientWidth) return;
    list.scrollLeft = Math.max(
      0,
      active.offsetLeft - (list.clientWidth - active.offsetWidth) / 2,
    );
  }
  const tabTriggers = shallowRef<HTMLElement[]>([]);
  watch(
    [tabsBar, options.tabItems],
    () => {
      tabTriggers.value = [
        ...(tabsBar.value?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []),
      ];
    },
    { flush: "post" },
  );
  useResizeObserver(tabsBar, revealActiveTab);
  useResizeObserver(tabTriggers, revealActiveTab);
  watch([tabsBar, tab], revealActiveTab, { flush: "post" });
  onBeforeUnmount(() => {
    if (scrollWatched) scrollWatched.style.scrollPaddingTop = "";
    scrollWatched?.removeEventListener("scroll", onSheetScroll);
    scrollWatched?.removeEventListener("wheel", noteReaderScroll);
    scrollWatched?.removeEventListener("touchmove", noteReaderScroll);
    scrollWatched?.removeEventListener("pointerdown", noteScrollbarPress);
    window.removeEventListener("keydown", noteScrollKey);
  });

  return { followHold, followDebate, toggleFollow };
}
