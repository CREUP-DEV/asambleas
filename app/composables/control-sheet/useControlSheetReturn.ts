import type { Ref } from "vue";
import type { AssemblyDto, LiveStateDto } from "~~/shared/types/api";
import {
  SHEET_FILTER_QUERY_KEYS,
  SHEET_QUERY,
  type SheetQueryPatch,
} from "./-filters";
import type { SheetRowDocument } from "./-model";
import {
  debateMoved,
  firstRowInView,
  readSheetReturn,
  scrollTopForAnchor,
  withSheetReturn,
  type SheetReturnState,
  type SheetReturnTab,
} from "./-return";
import { DOCUMENT_QUERY, type SheetTab } from "./-sheetView";

/**
 * Coming back to the control sheet (Back) finds it as it was left
 * (-return.ts): where the reader was is written into the page's own
 * history entry on leaving, and read again on Back or Forward within the
 * sheet and when the page mounts. Also «N enmiendas» of «General», which
 * opens «Enmiendas» on a document as a new entry of the history.
 */
export function useControlSheetReturn(options: {
  assembly: Readonly<Ref<AssemblyDto | null>>;
  live: Readonly<Ref<LiveStateDto | null>>;
  follow: Ref<boolean>;
  tab: Readonly<Ref<SheetTab>>;
  tabQueries: Map<SheetTab, SheetQueryPatch>;
  currentSheetQuery: () => SheetQueryPatch;
  tabQuery: (value: SheetTab) => SheetQueryPatch;
  documentOptions: Readonly<Ref<readonly { id: string; slug: string }[]>>;
  leaveDebateFor: (documentId: string) => void;
  amendmentsData: Readonly<Ref<unknown>>;
  searchDraft: Ref<string>;
  scrollArea: () => HTMLElement | null;
  rowBoxes: () => { id: string; top: number; bottom: number }[];
  barBottom: () => number;
  scrollToTabs: () => void;
  followDebate: (asked?: boolean, opening?: boolean) => Promise<boolean>;
  followHold: { held: boolean };
}) {
  const {
    assembly,
    live,
    follow,
    tab,
    tabQueries,
    searchDraft,
    scrollArea,
    rowBoxes,
    barBottom,
    followDebate,
    followHold,
  } = options;
  const route = useRoute();
  const router = useRouter();

  /**
   * Opens «Enmiendas» on a document from its row of «General» as a new entry
   * of the history (user's decision of 2026-11-23): where «General» was is
   * written into its own entry first (saveReturn), so Back brings the reader
   * there again (restoreOnBack).
   */
  async function openDocumentAmendments(
    document: SheetRowDocument,
    /** «N tuyas» (UXM-13): with «Mis enmiendas» on. */
    own = false,
  ): Promise<void> {
    const option = options.documentOptions.value.find(
      (entry) => entry.id === document.id,
    );
    if (!option) return;
    saveReturn();
    options.leaveDebateFor(option.id);
    amendmentsOpenedFrom = option.id;
    await router.push({
      query: {
        ...route.query,
        ...options.tabQuery("amendments"),
        [DOCUMENT_QUERY]: option.slug,
        ...(own ? { [SHEET_QUERY.own]: "si" } : {}),
      },
    });
    options.scrollToTabs();
    // «General» went with the button that had the focus: it goes on to the
    // document's selector, at the head of the list just opened (E-135).
    void nextTick(() => {
      const field = documentField.value?.$el;
      if (!(field instanceof HTMLElement)) return;
      field.querySelector("button")?.focus({ preventScroll: true });
    });
  }

  /** The selector of «Enmiendas», which a document opened from «General»
   * gives the focus to. */
  const documentField = ref<{ $el?: unknown } | null>(null);
  /**
   * The document whose «N enmiendas» opened «Enmiendas»: Back gives that
   * button the focus again if it went with the list (focusOpenedFrom).
   */
  let amendmentsOpenedFrom: string | null = null;
  function focusOpenedFrom(): void {
    const id = amendmentsOpenedFrom;
    amendmentsOpenedFrom = null;
    if (!id || tab.value !== "general") return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const button = [
      ...document.querySelectorAll<HTMLElement>(
        `[data-sheet-amendments="${CSS.escape(id)}"]`,
      ),
    ].find((element) => element.getClientRects().length > 0);
    button?.focus({ preventScroll: true });
  }

  /**
   * Writes where the reader is into this page's own history entry: on leaving
   * (a link, the app's navigation) and when the page itself goes (a reload).
   * Only while the browser's entry is still the sheet's: on Back or Forward
   * it has already moved to the other one, which must not get it.
   */
  function saveReturn(): void {
    const id = assembly.value?.id;
    if (!import.meta.client || !id) return;
    const entry = window.history.state as { current?: unknown } | null;
    if (entry?.current !== route.fullPath) return;
    tabQueries.set(tab.value, options.currentSheetQuery());
    const queries: SheetReturnState["tabQueries"] = {};
    for (const [key, query] of tabQueries) {
      queries[key as SheetReturnTab] = Object.fromEntries(
        Object.entries(query).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
    }
    const saved: SheetReturnState = {
      assemblyId: id,
      scrollTop: scrollArea()?.scrollTop ?? 0,
      anchor: firstRowInView(rowBoxes(), barBottom()),
      follow: follow.value,
      live: {
        agendaItemId: live.value?.agendaItemId ?? null,
        documentId: live.value?.documentId ?? null,
        amendmentId: live.value?.amendmentId ?? null,
      },
      tabQueries: queries,
      search: searchDraft.value,
    };
    try {
      window.history.replaceState(
        withSheetReturn(window.history.state, saved),
        "",
      );
    } catch {
      // A browser refusing the state only loses the way back.
    }
  }
  onBeforeRouteLeave(saveReturn);
  if (import.meta.client) useEventListener(window, "pagehide", saveReturn);

  /**
   * Back or Forward within the sheet (from «Enmiendas» opened on a row of
   * «General»): once the route follows the browser's entry, the list goes
   * back to where that entry says it was left (saveReturn).
   */
  let popped = false;
  if (import.meta.client) {
    useEventListener(window, "popstate", () => {
      popped = true;
    });
    const stopAfterEach = router.afterEach(() => {
      if (!popped) return;
      popped = false;
      const id = assembly.value?.id;
      if (!id) return;
      void nextTick(() => {
        const saved = readSheetReturn(
          window.history.state,
          id,
          SHEET_FILTER_QUERY_KEYS,
        );
        if (!saved) return;
        followHold.held = true;
        restoreScroll(saved, () => {
          followHold.held = false;
          focusOpenedFrom();
        });
      });
    });
    onScopeDispose(stopAfterEach);
  }

  /**
   * Puts the list back where it was: the saved scroll first, then, once laid
   * out, the saved row where it was under the tabs. Given up as soon as the
   * reader scrolls.
   */
  function restoreScroll(saved: SheetReturnState, done: () => void): void {
    const area = scrollArea();
    if (!area) {
      done();
      return;
    }
    let cancelled = false;
    const letGo = () => {
      cancelled = true;
    };
    const keys = (event: KeyboardEvent) => {
      if (
        [
          "ArrowUp",
          "ArrowDown",
          "PageUp",
          "PageDown",
          "Home",
          "End",
          " ",
        ].includes(event.key)
      ) {
        letGo();
      }
    };
    area.addEventListener("wheel", letGo, { passive: true });
    area.addEventListener("touchmove", letGo, { passive: true });
    window.addEventListener("keydown", keys);
    const finish = () => {
      area.removeEventListener("wheel", letGo);
      area.removeEventListener("touchmove", letGo);
      window.removeEventListener("keydown", keys);
      done();
    };
    requestAnimationFrame(() => {
      if (cancelled) return finish();
      area.scrollTop = saved.scrollTop;
      requestAnimationFrame(() => {
        const anchor = saved.anchor;
        const row = anchor
          ? rowBoxes().find((entry) => entry.id === anchor.rowId)
          : undefined;
        if (!cancelled && anchor && row) {
          area.scrollTop = scrollTopForAnchor(
            area.scrollTop,
            row.top,
            barBottom(),
            anchor.offset,
          );
        }
        finish();
      });
    });
  }

  onMounted(async () => {
    const id = assembly.value?.id;
    const saved = id
      ? readSheetReturn(window.history.state, id, SHEET_FILTER_QUERY_KEYS)
      : null;
    if (!saved) {
      void followDebate(false, true);
      return;
    }
    // Kept in the entry: Back again after Forward, or a reload, finds the
    // latest place written on leaving.
    const moved = saved.follow && debateMoved(saved.live, live.value);
    followHold.held = !moved;
    follow.value = saved.follow;
    for (const [key, query] of Object.entries(saved.tabQueries)) {
      if (key !== tab.value) tabQueries.set(key as SheetTab, query);
    }
    if (saved.search && saved.search !== searchDraft.value) {
      searchDraft.value = saved.search;
    }
    // The debate moved: follow it, unless there is nothing to follow
    // («Turnos de palabra», «Historial», nothing on screen, its document
    // already shown); then the sheet comes back where it was left.
    if (moved) {
      if (await followDebate(false, true)) return;
      followHold.held = true;
    }
    const release = () => {
      followHold.held = false;
    };
    // «Enmiendas» waits for its document's amendments, fetched again on the
    // way back.
    if (tab.value === "amendments" && !options.amendmentsData.value) {
      const stop = watch(options.amendmentsData, (data) => {
        if (!data) return;
        stop();
        void nextTick(() => restoreScroll(saved, release));
      });
      // Nothing coming (no document, a failed fetch): let following go.
      setTimeout(() => {
        stop();
        release();
      }, 5000);
      return;
    }
    void nextTick(() => restoreScroll(saved, release));
  });

  return { documentField, openDocumentAmendments };
}
