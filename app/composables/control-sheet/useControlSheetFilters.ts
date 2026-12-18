import type { Ref } from "vue";
import type { LiveStateDto } from "~~/shared/types/api";
import { positionsArePublic } from "~~/shared/utils/positions";
import {
  LIVE_AMENDMENT_STATES,
  type LiveAmendmentState,
} from "~/components/live-view/-model";
import type { SheetFilterGroup } from "~/components/control-sheet/Toolbar.vue";
import { intlLocale } from "~/utils/format";
import {
  AMENDMENT_SORT_KEYS,
  AMENDMENT_SORT_LEADS,
  AMENDMENT_VIEWS,
  DEFAULT_AMENDMENT_SORT,
  DEFAULT_GENERAL_SORT,
  EMPTY_AMENDMENT_FILTERS,
  EMPTY_GENERAL_FILTERS,
  GENERAL_SORT_KEYS,
  GENERAL_SORT_LEADS,
  GENERAL_VIEWS,
  KIND_FILTERS,
  POSITION_LEADS,
  RESULT_FILTERS,
  SHEET_QUERY,
  VOTE_FILTERS,
  activeFilterCount,
  amendmentSheetQuery,
  filtersKey,
  generalSheetQuery,
  isDefaultSort,
  keepSeen,
  matchingAmendmentIds,
  matchingGeneralIds,
  nextSort,
  parseAmendmentSheetQuery,
  parseGeneralSheetQuery,
  shownAmendmentRows,
  shownGeneralRows,
  type AmendmentSheetFilters,
  type AmendmentSortKey,
  type GeneralSheetFilters,
  type GeneralSortKey,
  type KindFilter,
  type PositionLead,
  type ResultFilter,
  type VoteFilter,
  type SheetQueryPatch,
  type SheetSort,
} from "./-filters";
import type { AmendmentSheetRow, GeneralSheetRow } from "./-model";
import type { SheetPanelSubject, SheetTab } from "./-sheetView";

/**
 * Sort keys a reader without a sheet key has no column for. «Tratado» is
 * everyone's (user's decision of 2026-11-19).
 */
const INTERNAL_SORT_KEYS: ReadonlySet<string> = new Set(["speakers"]);

/** How the presenter's answers read in «Primero» and «Filtros». */
const POSITION_LEAD_LABELS: Record<PositionLead, string> = {
  accept: "common.status.position.accept",
  transact: "common.status.position.transact",
  reject: "common.status.position.reject",
  // Pending or not given: one «Sin responder» (E-095).
  none: "controlSheet.positionNone",
};

const GENERAL_COLUMN_KEYS: Record<GeneralSortKey, string> = {
  number: "controlSheet.sort.agenda",
  item: "controlSheet.columns.item",
  proponent: "controlSheet.columns.proponent",
  treated: "controlSheet.columns.treated",
  result: "controlSheet.columns.result",
  votes: "controlSheet.columns.votes",
  speakers: "controlSheet.columns.speakers",
};
const AMENDMENT_COLUMN_KEYS: Record<AmendmentSortKey, string> = {
  treatment: "controlSheet.sort.treatment",
  document: "controlSheet.sort.document",
  code: "controlSheet.sort.presentation",
  authors: "controlSheet.columns.authors",
  kind: "controlSheet.columns.kind",
  position: "controlSheet.columns.position",
  treated: "controlSheet.columns.treated",
  result: "controlSheet.columns.result",
  vote: "controlSheet.columns.vote",
  speakers: "controlSheet.columns.speakers",
};

/** What a query value says, as the search box reads it. */
const firstQueryValue = (value: unknown) =>
  typeof value === "string"
    ? value
    : Array.isArray(value) && typeof value[0] === "string"
      ? value[0]
      : "";

/**
 * Sorting and filtering of «General» and «Enmiendas», kept in the query
 * (-filters.ts): the state each reader may use, «Filtros», the search box,
 * the rows each list shows (those seen under the filters in use stay, and so
 * do the row in debate and the one whose panel is open), and what the live
 * region says when the order or the filters change.
 */
export function useControlSheetFilters(options: {
  tab: Readonly<Ref<SheetTab>>;
  internal: Readonly<Ref<boolean>>;
  live: Readonly<Ref<LiveStateDto | null>>;
  selectedDocument: Readonly<
    Ref<Parameters<typeof positionsArePublic>[0] | null>
  >;
  generalRows: Readonly<Ref<GeneralSheetRow[]>>;
  amendmentRows: Readonly<Ref<AmendmentSheetRow[]>>;
  presentsAny: Readonly<Ref<boolean>>;
  presentingSelected: Readonly<Ref<boolean>>;
  ownMemberId: Readonly<Ref<string | null>>;
  panelOpen: Readonly<Ref<boolean>>;
  panelSubject: Readonly<Ref<SheetPanelSubject | null>>;
}) {
  const {
    tab,
    internal,
    live,
    generalRows,
    amendmentRows,
    presentsAny,
    presentingSelected,
    ownMemberId,
    panelOpen,
    panelSubject,
  } = options;
  const { t, locale } = useI18n();
  const route = useRoute();
  const router = useRouter();

  /**
   * Whether the reader reads the presenter's answers to the chosen document's
   * amendments: with a sheet key, once they are public, or when the sheet
   * gives it some (its presenters read them before).
   */
  const showPositions = computed(
    () =>
      internal.value ||
      (options.selectedDocument.value !== null &&
        positionsArePublic(options.selectedDocument.value)) ||
      amendmentRows.value.some((row) => row.position !== null),
  );

  /**
   * The state in the query as this reader may use it: without a sheet key,
   * no filter by observations and no sort by a column it does not have (a
   * link from someone else's sheet falls back to the defaults).
   */
  const generalState = computed(() => {
    const parsed = parseGeneralSheetQuery(route.query);
    // «Mis documentos» only for whoever presents one.
    const state = presentsAny.value
      ? parsed
      : { ...parsed, filters: { ...parsed.filters, mine: false } };
    if (internal.value) return state;
    return {
      ...state,
      sort: INTERNAL_SORT_KEYS.has(state.sort.key)
        ? DEFAULT_GENERAL_SORT
        : state.sort,
      filters: { ...state.filters, observations: false },
    };
  });
  const amendmentState = computed(() => {
    const parsed = parseAmendmentSheetQuery(route.query);
    // «Por responder» only on a document the reader presents; «Mis
    // enmiendas» only for a reader with a member.
    const state = {
      ...parsed,
      filters: {
        ...parsed.filters,
        mine: presentingSelected.value && parsed.filters.mine,
        own: ownMemberId.value !== null && parsed.filters.own,
      },
    };
    if (internal.value) return state;
    const hidden =
      INTERNAL_SORT_KEYS.has(state.sort.key) ||
      (!showPositions.value && state.sort.key === "position");
    return {
      ...state,
      sort: hidden ? DEFAULT_AMENDMENT_SORT : state.sort,
      filters: {
        ...state.filters,
        positions: showPositions.value ? state.filters.positions : [],
      },
    };
  });

  function replaceQuery(patch: SheetQueryPatch): void {
    void router.replace({ query: { ...route.query, ...patch } });
  }

  function setGeneral(
    sort: SheetSort<GeneralSortKey>,
    filters: GeneralSheetFilters,
  ): void {
    replaceQuery(generalSheetQuery({ sort, filters }));
  }

  function setAmendments(
    sort: SheetSort<AmendmentSortKey>,
    filters: AmendmentSheetFilters,
  ): void {
    replaceQuery(amendmentSheetQuery({ sort, filters }));
  }

  const generalSort = computed<SheetSort<GeneralSortKey>>({
    get: () => generalState.value.sort,
    set: (sort) => setGeneral(sort, generalState.value.filters),
  });
  const generalView = computed<GeneralSheetFilters["view"]>({
    get: () => generalState.value.filters.view,
    set: (view) =>
      setGeneral(generalSort.value, { ...generalState.value.filters, view }),
  });
  const amendmentSort = computed<SheetSort<AmendmentSortKey>>({
    get: () => amendmentState.value.sort,
    set: (sort) => setAmendments(sort, amendmentState.value.filters),
  });
  const amendmentView = computed<AmendmentSheetFilters["view"]>({
    get: () => amendmentState.value.filters.view,
    set: (view) =>
      setAmendments(amendmentSort.value, {
        ...amendmentState.value.filters,
        view,
      }),
  });

  // «Filtros»: one list per thing to filter by -------------------------------

  /** Members as a filter offers them: each once, by acronym. */
  function memberItems(
    members: Iterable<{ id: string; acronym: string }>,
  ): { value: string; label: string }[] {
    const byId = new Map<string, string>();
    for (const member of members) byId.set(member.id, member.acronym);
    return [...byId]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label, intlLocale(locale.value)));
  }

  const voteItems = computed(() =>
    VOTE_FILTERS.map((value) => ({
      value,
      label: t(`controlSheet.filters.votes.${value}`),
    })),
  );

  const generalGroups = computed<SheetFilterGroup[]>(() => {
    const filters = generalState.value.filters;
    const groups: SheetFilterGroup[] = [
      {
        key: "results",
        label: t("controlSheet.columns.result"),
        items: resultItems.value,
        selected: filters.results,
      },
      {
        key: "members",
        label: t("controlSheet.columns.proponent"),
        items: memberItems(
          generalRows.value.flatMap((row) =>
            row.documents.flatMap((document) =>
              document.proponent ? [document.proponent] : [],
            ),
          ),
        ),
        selected: filters.members,
      },
      {
        key: "votes",
        label: t("controlSheet.columns.votes"),
        items: voteItems.value,
        selected: filters.votes,
      },
    ];
    // The sheet's own notes: only whoever reads them filters by them.
    if (internal.value) {
      groups.push({
        key: "observations",
        label: t("controlSheet.columns.observations"),
        items: [
          {
            value: "with",
            label: t("controlSheet.filters.views.general.observations"),
          },
        ],
        selected: filters.observations ? ["with"] : [],
      });
    }
    // «Mis documentos» (user's decision of 2026-11-21).
    if (presentsAny.value) {
      groups.push({
        key: "mine",
        label: t("controlSheet.filters.mine.general.label"),
        items: [
          { value: "mine", label: t("controlSheet.filters.mine.general.item") },
        ],
        selected: filters.mine ? ["mine"] : [],
      });
    }
    return groups;
  });

  const amendmentGroups = computed<SheetFilterGroup[]>(() => {
    const filters = amendmentState.value.filters;
    const groups: SheetFilterGroup[] = [
      {
        key: "states",
        label: t("controlSheet.columns.result"),
        items: stateItems.value,
        selected: filters.states,
      },
      {
        key: "kinds",
        label: t("controlSheet.columns.kind"),
        items: KIND_FILTERS.map((value) => ({
          value,
          label: t(`controlSheet.kind.${value}`),
        })),
        selected: filters.kinds,
      },
      {
        key: "members",
        label: t("controlSheet.columns.authors"),
        items: memberItems(
          amendmentRows.value.flatMap((row) => row.amendment.authors),
        ),
        selected: filters.members,
      },
    ];
    if (showPositions.value) {
      groups.push({
        key: "positions",
        label: t("controlSheet.columns.position"),
        items: POSITION_LEADS.map((value) => ({
          value,
          label: t(POSITION_LEAD_LABELS[value]),
        })),
        selected: filters.positions,
      });
    }
    groups.push({
      key: "votes",
      label: t("controlSheet.columns.vote"),
      items: voteItems.value,
      selected: filters.votes,
    });
    // «Por responder»: what waits for the reader's answer as its presenter.
    if (presentingSelected.value) {
      groups.push({
        key: "mine",
        label: t("controlSheet.filters.mine.amendments.label"),
        items: [
          {
            value: "mine",
            label: t("controlSheet.filters.mine.amendments.item"),
          },
        ],
        selected: filters.mine ? ["mine"] : [],
      });
    }
    // «Mis enmiendas»: what the reader's member wrote, kept from one
    // document to the next (UXM-13).
    if (ownMemberId.value !== null) {
      groups.push({
        key: "own",
        label: t("controlSheet.filters.own.label"),
        items: [{ value: "own", label: t("controlSheet.filters.own.item") }],
        selected: filters.own ? ["own"] : [],
      });
    }
    return groups;
  });

  function onGeneralFilter(key: string, values: string[]): void {
    const filters = { ...generalState.value.filters };
    if (key === "results") filters.results = values as ResultFilter[];
    else if (key === "members") filters.members = values;
    else if (key === "votes") filters.votes = values as VoteFilter[];
    else if (key === "observations") filters.observations = values.length > 0;
    else if (key === "mine") filters.mine = values.length > 0;
    setGeneral(generalSort.value, filters);
  }

  function onAmendmentFilter(key: string, values: string[]): void {
    const filters = { ...amendmentState.value.filters };
    if (key === "states") filters.states = values as LiveAmendmentState[];
    else if (key === "kinds") filters.kinds = values as KindFilter[];
    else if (key === "members") filters.members = values;
    else if (key === "positions") filters.positions = values as PositionLead[];
    else if (key === "votes") filters.votes = values as VoteFilter[];
    else if (key === "mine") filters.mine = values.length > 0;
    else if (key === "own") filters.own = values.length > 0;
    setAmendments(amendmentSort.value, filters);
  }

  /** «Restablecer»: the default order, no filters, an empty search box. */
  function resetGeneral(): void {
    searchDraft.value = "";
    setGeneral(DEFAULT_GENERAL_SORT, EMPTY_GENERAL_FILTERS);
  }

  function resetAmendments(): void {
    searchDraft.value = "";
    setAmendments(DEFAULT_AMENDMENT_SORT, EMPTY_AMENDMENT_FILTERS);
  }

  function onGeneralSort(column: GeneralSortKey): void {
    generalSort.value = nextSort(
      generalSort.value,
      column,
      DEFAULT_GENERAL_SORT,
    );
  }

  function onAmendmentSort(column: AmendmentSortKey): void {
    amendmentSort.value = nextSort(
      amendmentSort.value,
      column,
      DEFAULT_AMENDMENT_SORT,
    );
  }

  /**
   * The search box: what is typed, written to the query (`q`) once typing
   * pauses. A change of the query from elsewhere (clearing, another tab, the
   * browser's back) comes back to the box, but not the one this box just
   * wrote, so nothing typed meanwhile is lost.
   */
  const searchDraft = ref(firstQueryValue(route.query[SHEET_QUERY.search]));
  const searchTyped = refDebounced(searchDraft, 300);
  let searchWritten: string | null = null;
  watch(searchTyped, (value) => {
    const next = value.trim();
    if (next === firstQueryValue(route.query[SHEET_QUERY.search]).trim()) {
      return;
    }
    searchWritten = next;
    replaceQuery({ [SHEET_QUERY.search]: next || undefined });
  });
  watch(
    () => firstQueryValue(route.query[SHEET_QUERY.search]).trim(),
    (value) => {
      if (value === searchWritten) {
        searchWritten = null;
        return;
      }
      if (value !== searchDraft.value.trim()) searchDraft.value = value;
    },
  );

  /**
   * Empties the box and forgets what it wrote: the debounce settles on ""
   * and writes nothing, and a write overtaken by the navigation that called
   * this is not waited for.
   */
  function clearSearchBox(): void {
    searchDraft.value = "";
    searchWritten = null;
  }

  function clearGeneralFilters(): void {
    searchDraft.value = "";
    setGeneral(generalSort.value, EMPTY_GENERAL_FILTERS);
  }

  function clearAmendmentFilters(): void {
    searchDraft.value = "";
    setAmendments(amendmentSort.value, EMPTY_AMENDMENT_FILTERS);
  }

  /**
   * The rows seen under the filters in use stay until the filters change, so
   * ticking «Tratado», a result coming in or an observation cleared never
   * makes a row vanish under the reader's hand.
   */
  const generalKept = shallowRef<ReadonlySet<string>>(new Set());
  watch(
    [
      () => filtersKey(generalState.value.filters),
      () => matchingGeneralIds(generalRows.value, generalState.value.filters),
    ],
    ([key, matching], previous) => {
      generalKept.value = keepSeen(
        generalKept.value,
        matching,
        key !== previous?.[0],
      );
    },
    { immediate: true },
  );
  const amendmentKept = shallowRef<ReadonlySet<string>>(new Set());
  watch(
    [
      () => filtersKey(amendmentState.value.filters),
      () =>
        matchingAmendmentIds(amendmentRows.value, amendmentState.value.filters),
    ],
    ([key, matching], previous) => {
      amendmentKept.value = keepSeen(
        amendmentKept.value,
        matching,
        key !== previous?.[0],
      );
    },
    { immediate: true },
  );

  /**
   * Whatever the filters, the row in debate stays («Seguir el debate» finds
   * it on the page) and so does the one whose panel is open.
   */
  const generalKeep = computed(() => {
    const ids = new Set(generalKept.value);
    const liveId = live.value?.agendaItemId;
    if (liveId) ids.add(liveId);
    if (panelOpen.value && panelSubject.value?.kind === "item") {
      ids.add(panelSubject.value.id);
    }
    return ids;
  });
  const amendmentKeep = computed(() => {
    const ids = new Set(amendmentKept.value);
    const liveId = live.value?.amendmentId;
    if (liveId) ids.add(liveId);
    if (panelOpen.value && panelSubject.value?.kind === "amendment") {
      ids.add(panelSubject.value.id);
    }
    return ids;
  });

  const shownGeneral = computed(() =>
    shownGeneralRows(
      generalRows.value,
      generalState.value.sort,
      generalState.value.filters,
      generalKeep.value,
      locale.value,
    ),
  );
  const shownAmendments = computed(() =>
    shownAmendmentRows(
      amendmentRows.value,
      amendmentState.value.sort,
      amendmentState.value.filters,
      amendmentKeep.value,
      locale.value,
    ),
  );
  const generalFlat = computed(
    () => !isDefaultSort(generalState.value.sort, DEFAULT_GENERAL_SORT),
  );
  const generalTotal = computed(
    () => generalRows.value.filter((row) => row.kind === "item").length,
  );
  const generalShownCount = computed(
    () => shownGeneral.value.filter((row) => row.kind === "item").length,
  );

  // «Todos / Pendientes / Tratados»: whether each row was treated is every
  // reader's (ControlSheetDto.treated).
  const generalViewItems = computed(() =>
    GENERAL_VIEWS.map((value) => ({
      value,
      label: t(`controlSheet.filters.views.general.${value}`),
    })),
  );
  const amendmentViewItems = computed(() =>
    AMENDMENT_VIEWS.map((value) => ({
      value,
      label: t(`controlSheet.filters.views.amendments.${value}`),
    })),
  );
  const resultItems = computed(() =>
    RESULT_FILTERS.map((value) => ({
      value,
      label: t(`controlSheet.result.${value}`),
    })),
  );
  const stateItems = computed(() =>
    LIVE_AMENDMENT_STATES.map((value) => ({
      value,
      label: t(`liveView.state.${value}.label`),
    })),
  );
  const generalSortItems = computed(() =>
    GENERAL_SORT_KEYS.filter(
      (value) => internal.value || !INTERNAL_SORT_KEYS.has(value),
    ).map((value) => ({
      value,
      label: t(GENERAL_COLUMN_KEYS[value]),
    })),
  );
  const amendmentSortItems = computed(() =>
    AMENDMENT_SORT_KEYS.filter(
      (value) =>
        (internal.value || !INTERNAL_SORT_KEYS.has(value)) &&
        (showPositions.value || value !== "position"),
    ).map((value) => ({
      value,
      label: t(AMENDMENT_COLUMN_KEYS[value]),
    })),
  );

  /**
   * The states the sorted column may put first («Primero»): a result in
   * «General»; a result or the presenter's answer in «Enmiendas».
   */
  const generalLeadItems = computed(() =>
    GENERAL_SORT_LEADS[generalSort.value.key] ? resultItems.value : [],
  );
  const amendmentLeadItems = computed(() => {
    const key = amendmentSort.value.key;
    if (!AMENDMENT_SORT_LEADS[key]) return [];
    if (key === "result") return stateItems.value;
    return POSITION_LEADS.map((value) => ({
      value,
      label: t(POSITION_LEAD_LABELS[value]),
    }));
  });

  const generalCount = computed(() =>
    t(
      "controlSheet.filters.count",
      { shown: generalShownCount.value, total: generalTotal.value },
      generalTotal.value,
    ),
  );
  const amendmentCountText = computed(() =>
    t(
      "controlSheet.filters.amendmentCount",
      {
        shown: shownAmendments.value.length,
        total: amendmentRows.value.length,
      },
      amendmentRows.value.length,
    ),
  );
  const generalActive = computed(() =>
    activeFilterCount(generalState.value.filters),
  );
  const amendmentActive = computed(() =>
    activeFilterCount(amendmentState.value.filters),
  );

  /**
   * What the live region says, written only when the order or the filters
   * change (never on a refetch): «Ordenado por Resultado, ascendente · 12 de
   * 30 puntos».
   */
  const listStatus = ref("");
  const listStateKey = computed(() =>
    tab.value === "general"
      ? `general|${generalState.value.sort.key}|${generalState.value.sort.dir}|${generalState.value.sort.lead ?? ""}|${filtersKey(generalState.value.filters)}`
      : `amendments|${amendmentState.value.sort.key}|${amendmentState.value.sort.dir}|${amendmentState.value.sort.lead ?? ""}|${filtersKey(amendmentState.value.filters)}`,
  );
  watch(
    listStateKey,
    () => {
      if (tab.value !== "general" && tab.value !== "amendments") return;
      const general = tab.value === "general";
      const sort = general
        ? generalState.value.sort
        : amendmentState.value.sort;
      const column = general
        ? GENERAL_COLUMN_KEYS[sort.key as GeneralSortKey]
        : AMENDMENT_COLUMN_KEYS[sort.key as AmendmentSortKey];
      const leads = general ? generalLeadItems.value : amendmentLeadItems.value;
      const lead = sort.lead
        ? leads.find((item) => item.value === sort.lead)?.label
        : undefined;
      listStatus.value = [
        t("controlSheet.sort.status", {
          column: t(column),
          direction: t(`controlSheet.sort.${sort.dir}`),
        }),
        lead ? t("controlSheet.sort.leadStatus", { state: lead }) : null,
        general ? generalCount.value : amendmentCountText.value,
      ]
        .filter(Boolean)
        .join(" · ");
    },
    { flush: "post" },
  );

  return {
    showPositions,
    generalState,
    amendmentState,
    generalSort,
    generalView,
    amendmentSort,
    amendmentView,
    generalGroups,
    amendmentGroups,
    onGeneralFilter,
    onAmendmentFilter,
    resetGeneral,
    resetAmendments,
    onGeneralSort,
    onAmendmentSort,
    searchDraft,
    clearSearchBox,
    clearGeneralFilters,
    clearAmendmentFilters,
    shownGeneral,
    shownAmendments,
    generalFlat,
    generalTotal,
    generalViewItems,
    amendmentViewItems,
    generalSortItems,
    amendmentSortItems,
    generalLeadItems,
    amendmentLeadItems,
    generalCount,
    amendmentCountText,
    generalActive,
    amendmentActive,
    listStatus,
  };
}
