import type { TabsItem } from "@nuxt/ui";
import type { Ref } from "vue";
import type {
  AgendaItemDto,
  AssemblyDto,
  ControlSheetDto,
  DocumentSummaryDto,
  LiveStateDto,
} from "~~/shared/types/api";
import { numberedAgendaTitle } from "~/utils/agendaTree";
import {
  SHEET_FILTER_QUERY_KEYS,
  clearedSheetQuery,
  type SheetQueryPatch,
} from "./-filters";
import {
  amendedDocuments,
  documentAgendaTrail,
  type AgendaTrailStep,
} from "./-model";
import {
  DOCUMENT_QUERY,
  TAB_QUERY,
  TAB_SLUGS,
  type SheetTab,
} from "./-sheetView";

/**
 * The control sheet's tab and the document of «Enmiendas», both kept in
 * the query, «Seguir el debate» being on, the document in debate and the
 * agenda trail of the chosen one. Each tab keeps its order, filters and
 * search as it left them (tabQueries).
 */
export function useControlSheetView(options: {
  internal: Readonly<Ref<boolean>>;
  assembly: Readonly<Ref<AssemblyDto | null>>;
  live: Readonly<Ref<LiveStateDto | null>>;
  sheet: Readonly<Ref<ControlSheetDto | null | undefined>>;
  items: Readonly<Ref<AgendaItemDto[]>>;
  agendaDocuments: Readonly<Ref<DocumentSummaryDto[]>>;
  /** Brings the page back to the tabs (useControlSheetLayout). */
  scrollToTabs: () => void;
  /** Empties the search box (useControlSheetFilters). */
  clearSearchBox: () => void;
}) {
  const { internal, live, sheet, items, agendaDocuments } = options;
  const { t } = useI18n();
  const route = useRoute();
  const router = useRouter();

  /**
   * «Seguir el debate»: on while the assembly is in session, unless the
   * reader turns it off, or opened a link that names a tab, an order or a
   * filter (user's decision of 2026-11-19): following would take it
   * somewhere else at once.
   */
  const linkNamesView = Object.keys(route.query).some(
    (key) => key === TAB_QUERY || SHEET_FILTER_QUERY_KEYS.includes(key),
  );
  const follow = ref(
    options.assembly.value?.status === "in_session" && !linkNamesView,
  );

  const tab = computed<SheetTab>({
    get: () => {
      const slug = route.query[TAB_QUERY];
      const match = (Object.keys(TAB_SLUGS) as SheetTab[]).find(
        (key) => TAB_SLUGS[key] === slug,
      );
      // The turns and the history are the sheet's own: a link to them opens
      // «General» to everyone else.
      if (!internal.value && (match === "turns" || match === "history")) {
        return "general";
      }
      return match ?? "general";
    },
    set: (value) => {
      // Following the debate, «Enmiendas» opens on the document in debate.
      const debated =
        value === "amendments" && follow.value ? debateDocument.value : null;
      void router.replace({
        query: {
          ...route.query,
          ...tabQuery(value),
          ...(debated ? { [DOCUMENT_QUERY]: debated.slug } : {}),
        },
      });
      options.scrollToTabs();
    },
  });

  /**
   * Each tab's order, filters and search as it left them (user's decision of
   * 2026-11-19): coming back to a tab finds them again, for as long as the
   * page stays open.
   */
  const tabQueries = new Map<SheetTab, SheetQueryPatch>();

  /** The order, filters and search in the query now. */
  function currentSheetQuery(): SheetQueryPatch {
    return Object.fromEntries(
      SHEET_FILTER_QUERY_KEYS.map((key) => {
        const value = route.query[key];
        const first = Array.isArray(value) ? value[0] : value;
        return [key, typeof first === "string" && first ? first : undefined];
      }),
    );
  }

  /**
   * The query that opens a tab. Each tab sorts and filters by its own
   * columns: another tab starts as it was left, or in its default order,
   * unfiltered, with the search box empty, so a search typed a moment before
   * (still on its way to the query) is never written on the other tab.
   */
  function tabQuery(value: SheetTab): SheetQueryPatch {
    if (value === tab.value) return {};
    tabQueries.set(tab.value, currentSheetQuery());
    options.clearSearchBox();
    return {
      ...clearedSheetQuery(),
      ...(tabQueries.get(value) ?? {}),
      [TAB_QUERY]: TAB_SLUGS[value],
    };
  }
  const tabItems = computed<TabsItem[]>(() => [
    { value: "general", label: t("controlSheet.tabs.general") },
    { value: "amendments", label: t("controlSheet.tabs.amendments") },
    ...(internal.value
      ? [
          {
            value: "turns",
            label: t("controlSheet.tabs.turns"),
            // Below sm, so the four tabs nearly fit the phone's strip (M-085).
            short: t("controlSheet.tabs.turnsShort"),
          },
          { value: "history", label: t("controlSheet.tabs.history") },
        ]
      : []),
  ]);

  const documentOptions = computed(() =>
    amendedDocuments(agendaDocuments.value, sheet.value ?? null, items.value),
  );
  /** The amendments «Enmiendas» lists of each document, for «General». */
  const amendmentCounts = computed<ReadonlyMap<string, number>>(
    () =>
      new Map(
        documentOptions.value.map((document) => [
          document.id,
          document.amendments,
        ]),
      ),
  );
  /**
   * The document in debate, among those with amendments the reader sees:
   * the one the Mesa has on screen, or else the first of the item in debate
   * (user's decision of 2026-11-19).
   */
  const debateDocument = computed(() => {
    const state = live.value;
    if (!state) return null;
    const onScreen = state.documentId
      ? documentOptions.value.find((entry) => entry.id === state.documentId)
      : undefined;
    if (onScreen) return onScreen;
    return state.agendaItemId
      ? (documentOptions.value.find(
          (entry) => entry.agendaItemId === state.agendaItemId,
        ) ?? null)
      : null;
  });
  /**
   * The document of the amendment whose panel is open (null with none open):
   * following the debate leaves it shown until the panel closes
   * (followWaitsForPanel), so the panel's row stays in the list.
   */
  const amendmentPanelDocumentId = ref<string | null>(null);
  const selectedDocument = computed(() => {
    const wanted = route.query[DOCUMENT_QUERY];
    const byId = (id: string | null) =>
      id ? documentOptions.value.find((document) => document.id === id) : null;
    return (
      documentOptions.value.find(
        (document) => document.slug === wanted || document.id === wanted,
      ) ??
      byId(amendmentPanelDocumentId.value) ??
      (follow.value ? debateDocument.value : null) ??
      documentOptions.value[0] ??
      null
    );
  });
  const selectItems = computed(() =>
    documentOptions.value.map((document) => ({
      value: document.id,
      label: document.title,
      description: [
        document.undecided > 0
          ? t(
              "controlSheet.document.undecided",
              { count: document.undecided },
              document.undecided,
            )
          : t(
              "controlSheet.document.total",
              { count: document.amendments },
              document.amendments,
            ),
        // What waits for the reader's answer, on a document it presents.
        document.presenting && document.awaitingAnswer > 0
          ? t(
              "controlSheet.answer.awaiting",
              { count: document.awaitingAnswer },
              document.awaitingAnswer,
            )
          : null,
      ]
        .filter(Boolean)
        .join(" · "),
    })),
  );
  const selectedDocumentId = computed<string | undefined>({
    get: () => selectedDocument.value?.id,
    set: (id) => {
      const document = documentOptions.value.find((entry) => entry.id === id);
      if (!document) return;
      leaveDebateFor(document.id);
      void router.replace({
        query: { ...route.query, [DOCUMENT_QUERY]: document.slug },
      });
    },
  });

  /**
   * The documents before and after the chosen one, in agenda order, for the
   * buttons beside the selector (user's decision of 2026-11-23).
   */
  const documentNeighbours = computed(() => {
    const list = documentOptions.value;
    const index = list.findIndex(
      (entry) => entry.id === selectedDocument.value?.id,
    );
    return {
      previous: index > 0 ? list[index - 1]! : null,
      next: index >= 0 && index < list.length - 1 ? list[index + 1]! : null,
    };
  });
  /** What each arrow says, in its tooltip and to screen readers (ARQ-26). */
  const neighbourLabels = computed(() => {
    const { previous, next } = documentNeighbours.value;
    return {
      previous: previous
        ? t("controlSheet.document.previous", { title: previous.title })
        : t("controlSheet.document.previousNone"),
      next: next
        ? t("controlSheet.document.next", { title: next.title })
        : t("controlSheet.document.nextNone"),
    };
  });

  /**
   * Following stops once the reader leaves what is in debate (user's decision
   * of 2026-11-20): opening another document's amendments, or scrolling the
   * row in debate out of view. Moving between «General» and «Enmiendas» on
   * the same document does not count; the button takes it back.
   */
  function leaveDebateFor(documentId: string): void {
    if (follow.value && debateDocument.value?.id !== documentId) {
      follow.value = false;
    }
  }

  /** Where the chosen document hangs in the agenda, root first. */
  const selectedTrail = computed<AgendaTrailStep[]>(() =>
    selectedDocument.value
      ? documentAgendaTrail(items.value, selectedDocument.value)
      : [],
  );

  /**
   * "2. Posicionamientos" for an item above the document, its own number
   * alone for the document's automatic sub-item ("2.2"), which carries its
   * title.
   */
  function trailLabel(step: AgendaTrailStep): string {
    const unlisted = t("agenda.unlisted.inText");
    return step.ownItem
      ? (step.number ?? unlisted)
      : numberedAgendaTitle(step.number, step.title, unlisted);
  }

  return {
    follow,
    tab,
    tabQueries,
    currentSheetQuery,
    tabQuery,
    tabItems,
    documentOptions,
    amendmentCounts,
    debateDocument,
    amendmentPanelDocumentId,
    selectedDocument,
    selectItems,
    selectedDocumentId,
    documentNeighbours,
    neighbourLabels,
    leaveDebateFor,
    selectedTrail,
    trailLabel,
  };
}
