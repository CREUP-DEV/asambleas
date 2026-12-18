import type { Ref } from "vue";
import { ASSEMBLY_TYPES } from "~~/shared/constants/assemblyTypes";
import { DEFAULT_ASSEMBLY_SETTINGS } from "~~/shared/constants/domain";
import type {
  AgendaItemDto,
  AmendmentDto,
  AmendmentOutcomeDto,
  AssemblyDto,
  ControlSheetAmendmentRowDto,
  ControlSheetDto,
  ControlSheetItemRowDto,
  ControlSheetNotesDto,
  DocumentSummaryDto,
  SpeakingTurnDto,
  VoteDto,
} from "~~/shared/types/api";
import type { RowPanelTarget } from "~/components/control-sheet/RowPanel.vue";
import type { useApi } from "~/composables/api/useApi";
import type { SheetQueryPatch } from "./-filters";
import {
  sheetTurnsFromNotes,
  type AmendmentSheetRow,
  type GeneralSheetRow,
  type ItemVoteContext,
} from "./-model";
import { indexOwnNotes } from "./-readers";
import {
  DOCUMENT_QUERY,
  TAB_QUERY,
  type SheetAmendments,
  type SheetPanelSubject,
  type SheetRead,
  type SheetRefreshable,
  type SheetTab,
} from "./-sheetView";

/**
 * The row panel of the control sheet (ControlSheetRowPanel): the row it
 * shows, kept while the lists change under it, «Mis notas», the Mesa's
 * latest headcount for votes on items, and every write it makes put in
 * place at once, then the sheet (and the amendments) read again with any
 * read on its way cancelled. `panelOpen` and `panelSubject` are the page's:
 * the lists keep the panel's row (useControlSheetFilters).
 */
export function useControlSheetPanel(options: {
  api: ReturnType<typeof useApi>;
  toast: ReturnType<typeof useToast>;
  assembly: Readonly<Ref<AssemblyDto | null>>;
  apiBase: Readonly<Ref<string>>;
  sectionPath: (section?: string) => string;
  sheet: Ref<ControlSheetDto | null | undefined>;
  sheetFetch: SheetRead;
  items: Readonly<Ref<AgendaItemDto[]>>;
  agendaDocuments: Readonly<Ref<DocumentSummaryDto[]>>;
  generalRows: Readonly<Ref<GeneralSheetRow[]>>;
  amendmentRows: Readonly<Ref<AmendmentSheetRow[]>>;
  panelOpen: Ref<boolean>;
  panelSubject: Ref<SheetPanelSubject | null>;
  amendmentPanelDocumentId: Ref<string | null>;
  selectedDocument: Readonly<Ref<{ id: string } | null>>;
  documentOptions: Readonly<Ref<readonly { id: string; slug: string }[]>>;
  keptAmendments: Ref<SheetAmendments | null | undefined>;
  amendmentsUrl: Readonly<Ref<string | null>>;
  amendmentsFetch: SheetRefreshable;
  leaveDebateFor: (documentId: string) => void;
  tabQuery: (value: SheetTab) => SheetQueryPatch;
  /** Follows the debate again (useControlSheetFollow). */
  followDebate: () => void;
}) {
  const {
    api,
    toast,
    assembly,
    apiBase,
    sheet,
    sheetFetch,
    generalRows,
    amendmentRows,
    panelOpen,
    panelSubject,
    amendmentPanelDocumentId,
  } = options;
  const { t } = useI18n();
  const route = useRoute();
  const router = useRouter();

  const canEdit = computed(() => sheet.value?.can.edit ?? false);
  const canModerate = computed(() => sheet.value?.can.moderate ?? false);

  /**
   * «Mis notas» (user's decision of 2026-11-21): every reader without the
   * sheet's key to edit gets a column with its own general private notes on
   * each document and amendment, read through their own endpoint (never part
   * of the sheet's answer, refetched on every live batch), and writes them in
   * the row's panel. Notes send no live event: they are read again
   * when the window comes back to the front, when the panel closes and after
   * a note is written there.
   */
  const showOwnNotes = computed(() => Boolean(sheet.value) && !canEdit.value);
  const ownNotesFetch = useAsyncData<ControlSheetNotesDto | null>(
    computed(
      () =>
        `control-sheet-notes:${showOwnNotes.value ? (assembly.value?.id ?? "none") : "none"}`,
    ),
    () =>
      showOwnNotes.value
        ? api.get<ControlSheetNotesDto>(`${apiBase.value}/control-sheet/notes`)
        : Promise.resolve(null),
    { default: () => null, lazy: true, server: false },
  );
  const ownNotes = computed(() =>
    showOwnNotes.value ? indexOwnNotes(ownNotesFetch.data.value) : null,
  );
  function refreshOwnNotes(): void {
    if (showOwnNotes.value) void ownNotesFetch.refresh();
  }
  if (import.meta.client) useEventListener(window, "focus", refreshOwnNotes);
  /** What the row's panel needs for «Mis notas». */
  const panelOwnNotes = computed(() =>
    showOwnNotes.value
      ? {
          documentPath: (slug: string) =>
            options.sectionPath(`documentos/${encodeURIComponent(slug)}`),
        }
      : null,
  );
  const freshPanelTarget = computed<RowPanelTarget | null>(() => {
    const subject = panelSubject.value;
    if (!subject) return null;
    if (subject.kind === "item") {
      // Only as a row of its own: an item left as a heading is off the sheet.
      const row = generalRows.value.find(
        (entry) => entry.id === subject.id && entry.kind === "item",
      );
      return row ? { kind: "item", row } : null;
    }
    const row = amendmentRows.value.find(
      (entry) => entry.amendment.id === subject.id,
    );
    return row
      ? {
          kind: "amendment",
          row,
          code: row.amendment.code ?? t("amendment.unnumberedLabel"),
        }
      : null;
  });
  /**
   * The panel's row: the fresh one while the lists hold it, the last one seen
   * otherwise (the reader choosing another document, a refetch on the way;
   * following the debate waits for an amendment's panel to close), so the
   * panel and what is being typed in it never vanish. An item
   * the sheet no longer holds closes its panel (below); the last row only
   * fills it while it closes.
   */
  const lastPanelTarget = shallowRef<RowPanelTarget | null>(null);
  watch(freshPanelTarget, (target) => {
    if (target) lastPanelTarget.value = target;
  });
  const panelTarget = computed<RowPanelTarget | null>(() => {
    const fresh = freshPanelTarget.value;
    if (fresh) return fresh;
    const last = lastPanelTarget.value;
    const subject = panelSubject.value;
    if (!last || !subject) return null;
    const id = last.kind === "item" ? last.row.id : last.row.amendment.id;
    return last.kind === subject.kind && id === subject.id ? last : null;
  });

  /**
   * Closes the panel of an item that left the sheet, saying why: the vote
   * that alone kept it there is no longer in force (`byVote`), or it went
   * some other way (taken off by hand, deleted, left as a heading).
   */
  function closeLeftItemPanel(byVote: boolean): void {
    panelOpen.value = false;
    toast.add({
      title: byVote
        ? t("controlSheet.itemVotes.leftSheet")
        : t("controlSheet.panel.leftSheet"),
      icon: "i-lucide-list-x",
    });
  }

  // An item that leaves the sheet through someone else's write (its vote
  // voided on another device, taken off by hand elsewhere, deleted) closes
  // its panel once the sheet that says so has landed, rather than keep
  // offering to change a row that is no longer there. Amendments keep the
  // last row seen instead (following the debate to another document).
  watch(
    [freshPanelTarget, () => sheetFetch.pending.value],
    ([fresh, pending]) => {
      const subject = panelSubject.value;
      if (!panelOpen.value || subject?.kind !== "item" || fresh || pending) {
        return;
      }
      const last = lastPanelTarget.value;
      closeLeftItemPanel(
        last?.kind === "item" &&
          last.row.id === subject.id &&
          last.row.itemVotes.some((vote) => vote.voidedAt === null),
      );
    },
  );

  function openItem(row: GeneralSheetRow): void {
    lastPanelTarget.value = { kind: "item", row };
    panelSubject.value = { kind: "item", id: row.id };
    amendmentPanelDocumentId.value = null;
    panelOpen.value = true;
  }

  function openAmendment(row: AmendmentSheetRow): void {
    lastPanelTarget.value = {
      kind: "amendment",
      row,
      code: row.amendment.code ?? t("amendment.unnumberedLabel"),
    };
    panelSubject.value = { kind: "amendment", id: row.amendment.id };
    amendmentPanelDocumentId.value = row.amendment.documentId;
    panelOpen.value = true;
  }

  /**
   * The panel's notice of observations that could not be saved opens their
   * row again: the row as the lists hold it now, else as it was last seen;
   * an amendment of another document shows that document's amendments, so
   * its row is a live one. The document shown is read before the panel opens:
   * opening it makes its own document the shown one (amendmentPanelDocumentId)
   * while the query names none.
   */
  function reopenPanel(target: RowPanelTarget): void {
    if (target.kind === "item") {
      openItem(target.row);
      return;
    }
    const shownDocumentId = options.selectedDocument.value?.id;
    openAmendment(target.row);
    const documentId = target.row.amendment.documentId;
    const document = options.documentOptions.value.find(
      (entry) => entry.id === documentId,
    );
    if (document && shownDocumentId !== documentId) {
      options.leaveDebateFor(documentId);
      void router.replace({
        query: {
          ...route.query,
          ...options.tabQuery("amendments"),
          [TAB_QUERY]: "enmiendas",
          [DOCUMENT_QUERY]: document.slug,
        },
      });
    }
  }

  /**
   * Following the debate waited for the amendment's panel to close
   * (useControlSheetFollow sets it).
   */
  const followWait = { waiting: false };
  watch(panelOpen, (open) => {
    if (open) return;
    amendmentPanelDocumentId.value = null;
    // A note on the amendment may have been written in the panel.
    refreshOwnNotes();
    if (followWait.waiting) {
      followWait.waiting = false;
      options.followDebate();
    }
  });

  /**
   * Puts a saved row in place at once, then fetches the sheet again with any
   * request already on its way cancelled: that one may have read the row
   * before this write, and would put the old row back when it lands (its own
   * live event only joins it).
   */
  function onItemSaved(row: ControlSheetItemRowDto): void {
    const current = sheet.value;
    if (!current) return;
    sheet.value = {
      ...current,
      itemRows: [
        ...current.itemRows.filter((entry) => entry.id !== row.id),
        row,
      ],
    };
    void sheetFetch.refresh({ dedupe: "cancel" });
  }

  /**
   * A vote on an item recorded, voided or made unanimous from the panel: in
   * place at once, then the sheet again, as onItemSaved. Null (a write
   * failed) only fetches it again. Voiding the vote that alone kept an item
   * on the sheet takes the item off it: so goes its panel, as when it is
   * taken off by hand, rather than showing the vote still in force.
   */
  function onVoteChanged(vote: VoteDto | null): void {
    const current = sheet.value;
    if (vote && current) {
      sheet.value = {
        ...current,
        itemVotes: [
          ...(current.itemVotes ?? []).filter((entry) => entry.id !== vote.id),
          vote,
        ],
      };
      const subject = panelSubject.value;
      if (
        panelOpen.value &&
        subject?.kind === "item" &&
        subject.id === vote.subjectId &&
        !generalRows.value.some(
          (row) => row.id === subject.id && row.kind === "item",
        )
      ) {
        closeLeftItemPanel(true);
      }
    }
    void sheetFetch.refresh({ dedupe: "cancel" });
  }

  /**
   * The Mesa's latest headcount, the base of a vote on the members present
   * (undefined until it loads, null when there is none), for those who
   * record votes on items. Only the row's panel records votes, so it is read
   * while one is open, and again with each count meanwhile (HOJ-8). Only
   * the latest is read, so in the room's lighter shape (`?for=live`), which
   * carries it whole: the earlier counts' entries and the roll call a new
   * count lists stay with the console.
   */
  const headcounts = useHeadcounts({
    baseUrl: apiBase,
    key: computed(() => String(route.params.assembly ?? "")),
    enabled: computed(
      () => panelOpen.value && (canEdit.value || canModerate.value),
    ),
    live: true,
  });
  const voteContext = computed<ItemVoteContext>(() => ({
    status: assembly.value?.status ?? "draft",
    type: assembly.value?.type ?? ASSEMBLY_TYPES.AGO,
    settings: {
      ...DEFAULT_ASSEMBLY_SETTINGS,
      ...(assembly.value?.settings ?? {}),
    },
    headcount: headcounts.data.value ? headcounts.latest.value : undefined,
  }));

  function onAmendmentSaved(row: ControlSheetAmendmentRowDto): void {
    const current = sheet.value;
    if (!current) return;
    sheet.value = {
      ...current,
      amendmentRows: [
        ...current.amendmentRows.filter((entry) => entry.id !== row.id),
        row,
      ],
    };
    void sheetFetch.refresh({ dedupe: "cancel" });
  }

  /** The document of the amendment in the panel: who answers it, its rule. */
  const panelDocument = computed(() => {
    const target = panelTarget.value;
    if (target?.kind !== "amendment") return null;
    const id = target.row.amendment.documentId;
    return (
      options.agendaDocuments.value.find((document) => document.id === id) ??
      null
    );
  });

  /** The document of an amendment's row has its final vote. */
  const panelFinalVoted = computed(() => {
    const id = panelDocument.value?.id;
    return Boolean(
      id && sheet.value?.documents.find((entry) => entry.id === id)?.finalVote,
    );
  });

  /**
   * An amendment as a write from the panel answered it, in its document's
   * list at once (only that document's list holds it).
   */
  function putAmendment(updated: AmendmentDto): void {
    const current = options.keptAmendments.value;
    if (!current || current.documentId !== updated.documentId) return;
    options.keptAmendments.value = {
      ...current,
      amendments: current.amendments.map((amendment) =>
        amendment.id === updated.id ? updated : amendment,
      ),
    };
  }

  /** The sheet and the amendments again, with any fetch on its way cancelled. */
  function refetchAfterPanelWrite(): void {
    void sheetFetch.refresh({ dedupe: "cancel" });
    if (options.amendmentsUrl.value) {
      void options.amendmentsFetch.refresh({ dedupe: "cancel" });
    }
  }

  /**
   * An answer given from the panel: in place at once, in the amendment and in
   * the sheet's own answers (the row shows the sheet's first, newerPosition),
   * so the row, its badge and the panel show it, and the panel's choice reads
   * as saved; then the sheet and the amendments again, as onItemSaved. Never
   * joined to a fetch on its way: it may have read before the write.
   */
  function onPositionSaved(updated: AmendmentDto): void {
    putAmendment(updated);
    const current = sheet.value;
    const position = updated.position;
    if (current && position) {
      sheet.value = {
        ...current,
        positions: [
          ...current.positions.filter(
            (entry) => entry.amendmentId !== updated.id,
          ),
          { amendmentId: updated.id, position },
        ],
      };
    }
    refetchAfterPanelWrite();
  }

  /**
   * A result recorded or annulled from the panel: the amendment in place at
   * once (its buttons follow it), then the sheet and the amendments again
   * (a vote or a reopening may change others). Null (a final vote, a write
   * that failed) only fetches them again.
   */
  function onResultChanged(outcome: AmendmentOutcomeDto | null): void {
    if (outcome) putAmendment(outcome.amendment);
    refetchAfterPanelWrite();
  }

  /**
   * Someone noted as having spoken, or taken back, from the panel: the
   * notes' answer (every turn that spoke) goes in at once, filtered as the
   * sheet filters it, so the panel's chips and the column show it in the same
   * tick; then the sheet again, with any fetch on its way cancelled.
   */
  function onSpeakersUpdated(turns: SpeakingTurnDto[]): void {
    const current = sheet.value;
    if (current) {
      sheet.value = {
        ...current,
        turns: sheetTurnsFromNotes(
          turns,
          new Set(options.items.value.map((item) => item.id)),
        ),
      };
    }
    void sheetFetch.refresh({ dedupe: "cancel" });
  }

  return {
    canEdit,
    canModerate,
    ownNotes,
    refreshOwnNotes,
    panelOwnNotes,
    panelTarget,
    openItem,
    openAmendment,
    reopenPanel,
    followWait,
    onItemSaved,
    onVoteChanged,
    headcounts,
    voteContext,
    onAmendmentSaved,
    panelDocument,
    panelFinalVoted,
    onPositionSaved,
    onResultChanged,
    onSpeakersUpdated,
  };
}
