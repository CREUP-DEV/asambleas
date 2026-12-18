<script setup lang="ts">
import type { ComponentPublicInstance } from "vue";
import { unrefElement } from "@vueuse/core";
import {
  UNFOLDED,
  foldOnScroll,
  settleFold,
  type FoldState,
} from "~/components/document/-fold";
import {
  documentCanAmend,
  documentCanEditDraft,
  documentCanEditRecord,
  documentCanExportClean,
  documentCanTransact,
  documentDownloadsWithAmendments,
  documentInReview,
  documentIsPublished,
  documentOwnsASource,
  documentPositionsAction,
  documentPresentedBy,
  documentReviewLeads,
  documentShowsAcceptedToggle,
  documentShowsReviewEntry,
  documentShowsTransactEntry,
  documentTransactsAny,
} from "~/composables/document/-documentPage";
import type { OutlineEntry } from "~/components/content/ContentView.vue";
import type {
  AmendmentComposerAuthorsDto,
  AmendmentDto,
} from "~~/shared/types/api";
import { consolidate } from "~~/shared/utils/content/consolidate";
import { consolidateApproved } from "~~/shared/utils/content/passages";
import {
  sameBlocks,
  usePendingConciliation,
} from "~/composables/document/pendingConciliation";
import {
  screenApprovalFill,
  withFilledApprovalLine,
  withFilledApprovalLineAnnotated,
} from "~/composables/document/approvalFill";
import {
  firstTouchedBlockId,
  touchedBlockIds,
  validateOps,
} from "~~/shared/utils/content/ops";
import { useBlockLabels } from "~/composables/document/useBlockLabels";
import { kindAcceptsFile } from "~~/shared/utils/documentFormat";
import {
  DETAIL_ENTRY_STATE,
  detailEntryWrite,
  ownsDetailEntry,
} from "~/composables/amendment/-detailEntry";
import {
  proponentReviewBacklog,
  transactionalSourceCandidates,
  transactionalSourceEligible,
  transactionalStandIn,
} from "~/composables/amendment/transactional";
import {
  amendmentNeighbours,
  amendmentReviewQueue,
  amendmentsAwaitingActor,
  amendmentKindChipOf,
  applyAmendmentQuickFilter,
  CONTENT_AMENDMENT_KINDS,
  consolidationInputs,
  isAmendmentAuthor,
  isAmendmentPrivate,
  presenterSeesValidated,
  revealAmendmentKind,
  type AmendmentComposerMode,
  type AmendmentReviewFilter,
} from "~/composables/amendment/workspace";
import {
  DOCUMENT_AMEND_QUERY,
  DOCUMENT_AMEND_SELECTION_QUERY,
  parseAmendSelection,
  type TextSpan,
  DOCUMENT_AMENDMENTS_QUERY,
  DOCUMENT_AMENDMENTS_UNREAD,
} from "~/composables/document/documentLinks";
import {
  documentAudience,
  documentProgress,
} from "~/composables/document/documentProgress";
import { provideSheetObservations } from "~/composables/document/useSheetObservations";
import { selectionExcerpt } from "~/components/amendment/-touchSelection";
import { useScrollFade } from "~/composables/shell/useScrollFade";
import {
  contentPages,
  documentPagesTarget,
  useDocumentPages,
} from "~/composables/document/useDocumentPages";
import { scrollParentOf } from "~/utils/scrollAnchor";
import { AGREEMENTS_RECORD } from "~~/shared/constants/domain";

/**
 * Document workspace (inside the assembly hub). Its one primary action, for
 * those who can amend, is "Presentar enmienda": it opens the whole text in
 * an editor (AmendmentComposer) in place of the text and the list, at the
 * paragraph the reader had at the top of the text (or the one they had
 * selected). Over the original text the same editor opens from the text
 * itself (AmendmentTextActions): a right click on it offers "Hacer
 * enmienda aquí", at that paragraph and with the text the reader had
 * selected, if any, selected in the editor too; selecting text shows
 * "Enmendar" in a bar over it. Everything changed there is one amendment. Under the button,
 * three links with a sentence each open the other ways to amend: changing a
 * word everywhere, sending the document back and proposing an alternative
 * text.
 *
 * The document's presenters, main and co-presenters (and the Mesa, which
 * can answer for them), get "Revisar enmiendas", with how many amendments
 * wait for the presenters' answer (validated and published, a late one
 * before its admission too, and for a transactional, accepted by the main
 * authors; none once the document was voted), which leads to the guided
 * review (.../revisar). For a presenter with something pending it is the
 * primary button instead of "Presentar una enmienda".
 *
 * "Proponer una transaccional" (any member who can amend, the document's
 * presenter, and the Mesa) is a secondary action with a visible button: in
 * the header, on a group of amendments on the same passage, and in an
 * amendment's detail. Its composer opens in
 * place of the list, with the passage it rewrites marked in the text.
 *
 * The text is on the left, with four views as visible tabs (original with
 * gutter markers, one amendment over the full text, live consolidation with
 * provenance, side by side: on wide screens it takes the whole workspace
 * until an amendment or a composer is opened). The view only changes when
 * the reader picks a tab or presses "Ver en el documento" in an amendment's
 * detail, never by selecting an amendment. The
 * original text marks in its margin, with a thin line, the paragraphs that
 * undecided amendments act on (pressing one lists them); "Enmiendas en el
 * margen" turns the lines off, per browser. The
 * amendments are on the right, grouped by the passage they act on, under
 * visible chips: "Todas", "Pendientes", "Sin leer" and "Fuera de plazo"
 * filter the list, "Mías" shows where the actor's own stand with the Secretaría
 * (its badge counts what waits for them), and "Más filtros" holds the rest.
 * An open amendment takes the panel and is read on its own: "Anterior ·
 * 3 de 17 · Siguiente" walks the list as filtered (also with the arrow
 * keys and K / J), and "Volver a la lista" goes back to it (the slideover
 * of a narrow screen leaves it out: its X closes it). Corrections the
 * Secretaría asked for get a notice above
 * the workspace; the Secretaría gets a quiet line with what it still has to
 * review or publish, and what it sent back for correction (those drafts are
 * listed only under that filter). Secondary links live in the header's
 * "Más" menu. On narrow screens the two panels stack behind a toggle and
 * the amendment detail opens in a slideover.
 *
 * `?enmienda=<id>` opens that amendment (links from the home page),
 * `?transaccional=<id>,<id>` opens the transactional composer on those
 * amendments (from the presenter's review, "Transaccionar"),
 * `?enmendar=<block>` opens the amendment editor at that paragraph (from
 * the reader of an agenda item) and `?enmiendas=sin-leer` lists the
 * amendments left to read (documentLinks.ts). The open
 * amendment is kept in the address, so its link can be shared.
 *
 * The account's private notes on the document (DocumentNotes) open from
 * "Notas" in the header; the ones on the text are marked on the original
 * text, and its right-click menu offers "Añadir nota aquí".
 *
 * A PDF document shows its file, or says it is still to be uploaded. An
 * unpublished one says amendments open once the Secretaría publishes it,
 * unless it takes none or is back with its presenters for a correction (the
 * header then says who acts next).
 */

interface TextViewHandle {
  getSelectedBlockIds: () => string[];
  scrollToBlock: (
    blockId: string,
    options?: { align?: "center" | "start"; focus?: boolean },
  ) => void;
  currentHeading: () => string | null;
  outline: OutlineEntry[];
  /** The PDF page being read, when the view shows pages. */
  currentPage?: number | null;
  root: HTMLElement | null;
}

type TextMode = "original" | "amended" | "consolidated" | "compare";
type Pane = "text" | "amendments";
type ListTab = "all" | "mine";

interface ComposerState {
  key: number;
  mode: AmendmentComposerMode;
  /** Base block the editor opens at: where the reader was. */
  startBlockId: string | null;
  /** Text the reader had selected there, selected in the editor too. */
  startSelection: TextSpan | null;
  draftId: string | null;
  /**
   * The draft's real authors, when the viewer reads offices of the CEA
   * among them as the generic "CEA" (`loadDraftAuthors`); null otherwise.
   */
  draftAuthors: AmendmentComposerAuthorsDto | null;
}

interface TransactionalState {
  key: number;
  /** Amendments it starts from (none: the author picks them). */
  sourceIds: string[];
  /** Include them in this existing transactional (an inclusion). */
  reviseId?: string;
  /**
   * The amendment whose detail opened it: the focus goes back to its card
   * (ACC-4).
   */
  originId: string | null;
}

const { t, locale } = useI18n();
const api = useApi();
const toast = useToast();
const route = useRoute();
const router = useRouter();
const { member } = useMe();
const workspace = useDocumentWorkspace();
const {
  assembly,
  document,
  base,
  amendments: list,
  amendmentsUrl,
  documentPath,
  pending,
  errorStatusCode,
  refreshAll,
  refreshDocument,
} = workspace;

/** Base url of this document's API, by ids (its signing's routes). */
const documentApi = computed(() =>
  assembly.value && document.value
    ? `/api/assemblies/${encodeURIComponent(assembly.value.id)}/documents/${encodeURIComponent(document.value.id)}`
    : "",
);

useHead({
  title: () => document.value?.title ?? t("workspace.title"),
});

/**
 * The wide layout (the folded header's way through, the list beside the
 * text, the detail in its panel), only once mounted. The media query is read
 * on the client during setup, before hydration: the server and the
 * hydrating client both render the narrow tree, so their nodes and their
 * `useId` order agree, and the switch to the wide one after mount is a
 * change Vue patches. Called before the hooks below that read it, so it is
 * already true when they run.
 */
const mounted = useMounted();
const desktopQuery = useMediaQuery("(min-width: 1024px)");
const isDesktop = computed(() => mounted.value && desktopQuery.value);
const textView = useTemplateRef<TextViewHandle>("textView");
const draftView = useTemplateRef<TextViewHandle>("draftView");

/** The headings of the text on show, for its index (two or more). */
const textOutline = computed(() => textView.value?.outline ?? []);
const draftOutline = computed(() => draftView.value?.outline ?? []);
const workspaceBox = useTemplateRef<HTMLElement>("workspaceBox");

// Document state ----------------------------------------------------------------

// Who may do what, and which entries show: the rules are in -documentPage.ts
// (MAN-11), tested; these computed values pass them what the page reads.
const isStructured = computed(() => document.value?.format === "structured");
const isPublished = computed(() =>
  documentIsPublished(document.value, base.value.length),
);
const canAmend = computed(() =>
  documentCanAmend(document.value, isPublished.value),
);
const finalText = computed(
  () => document.value?.consolidatedVersion?.blocks ?? null,
);
/**
 * The acta de acuerdos is never amended: its text is the version in force,
 * which «Regenerar» and its corrections replace, never the base frozen when
 * it was first published (user's report of 2026-11-24). Null for any other
 * document, and before the record has one.
 */
const recordInForce = computed(() =>
  document.value?.generated === AGREEMENTS_RECORD ? finalText.value : null,
);
/** The working draft is edited on .../editar until the text is frozen. */
const canEditDraft = computed(() => documentCanEditDraft(document.value));
/**
 * Secretaría manages the document record there at every stage (metadata,
 * amendment window, status), also once the text is frozen: published,
 * withdrawn or postponed after publication.
 */
/** The Secretaría looks at a presented document to validate it. */
const reviewing = computed(() => documentInReview(document.value));
const writable = useAssemblyWritable();
const canEditRecord = computed(() =>
  documentCanEditRecord(document.value, canEditDraft.value, writable.value),
);
/**
 * The header tells the presenter of a draft what comes next ("Tienes que
 * corregirlo: …") with its own button ("Corregir y volver a enviar"); the
 * page then offers no second "Editar borrador". The Secretaría, which has
 * no such step, keeps that button.
 */
const headerHasNextStep = computed(() => {
  const doc = document.value;
  if (!doc || !canEditDraft.value) return false;
  const audience = documentAudience(doc, {
    memberId: member.value?.id,
    manager: doc.can.manage,
  });
  return documentProgress(doc, audience).action !== null;
});
/** Assembly decisions, to show how late amendments were admitted. */
const decisionsUrl = computed(() =>
  assembly.value
    ? `/api/assemblies/${encodeURIComponent(assembly.value.id)}/decisions`
    : undefined,
);
const blockLabelsOf = useBlockLabels();
const labels = computed(() => blockLabelsOf.labelsOf(base.value));

/**
 * The viewer's member presents the document, as main presenter or
 * co-presenter: any of them answers the amendments to it.
 */
const isDocumentPresenter = computed(() =>
  documentPresentedBy(document.value, member.value?.id ?? null),
);

/**
 * Any member who can amend, the document's presenters and the Mesa may
 * propose a transactional over published, undecided amendments while the
 * text is open. The server also lets the authors of the chosen amendments
 * do it; it checks the rest.
 */
const canTransact = computed(() =>
  documentCanTransact({
    document: document.value,
    structured: isStructured.value,
    published: isPublished.value,
    assemblyClosed: assembly.value?.status === "closed",
    hasMember: Boolean(member.value),
    presenter: isDocumentPresenter.value,
    transactsAny: () => transactAny.value,
    // Only the parties (user's decision of 2026-11-20): one of the
    // amendments it would combine must be the member's own.
    ownsASource: () =>
      documentOwnsASource(
        list.listed.value,
        member.value?.id ?? null,
        list.byId.value,
      ),
  }),
);
/**
 * Whether the viewer may combine anyone's amendments in a transactional:
 * the Mesa, the document's presenters, or anyone when the assembly opens
 * it (`transactionalProposers: "anyone"`). Otherwise only those whose
 * originals include one the viewer's member presented.
 */
const transactAny = computed(() =>
  documentTransactsAny(
    document.value,
    isDocumentPresenter.value,
    assembly.value?.settings?.transactionalProposers,
  ),
);
const transactionalCandidates = computed(() =>
  canTransact.value ? transactionalSourceCandidates(list.listed.value) : [],
);

/**
 * What waits for the main presenter's answer (document.proponent) in the
 * review mode, by the document's rule: the review mode's pending steps.
 * Answers belong to the amendment, so the main presenter and the Mesa,
 * which answers for it, count the same ones.
 */
const reviewBacklog = computed(() =>
  proponentReviewBacklog(
    list.listed.value,
    document.value?.acceptedAmendments ?? "vote",
    {
      finalVoted: Boolean(document.value?.finalVote),
      presenterSeesValidated: presenterSeesValidated(document.value),
    },
  ),
);
/** Status of any amendment, so a transactional tells whether it replaced its sources. */
function amendmentStatusOf(id: string) {
  return list.byId.value.get(id)?.status;
}
const showReviewEntry = computed(() =>
  documentShowsReviewEntry(
    document.value,
    isStructured.value,
    isPublished.value,
    list.listed.value.length,
  ),
);
/**
 * "Revisar enmiendas" leads for the presenter with something pending,
 * unless a composer is open.
 */
const reviewIsPrimary = computed(() =>
  documentReviewLeads({
    reviewEntry: showReviewEntry.value,
    presenter: isDocumentPresenter.value,
    backlog: reviewBacklog.value.total,
    composing: composing.value,
  }),
);

/** "Proponer una transaccional", in "Más" while there is something to combine. */
const showTransactEntry = computed(() =>
  documentShowsTransactEntry(
    canTransact.value,
    composing.value,
    transactionalCandidates.value.length,
  ),
);

/**
 * The text as a PDF: the published one, or the draft for managers
 * (canExportWorkingDraft).
 */
const canExportClean = computed(() =>
  documentCanExportClean(document.value, isStructured.value),
);
const cleanExport = useTemplateRef<{ start: () => Promise<void> }>(
  "cleanExport",
);

/**
 * A published text goes out with its amendments too (user's decision of
 * 2026-11-20): the documentation package with this document alone
 * (ExportPackageDialog, every published amendment, its filters at hand),
 * and the annotated PDF, the text with the approved amendments marked and
 * an annex of all of them.
 */
const canDownloadWithAmendments = computed(() =>
  documentDownloadsWithAmendments(document.value, isStructured.value),
);
const annotatedExport = useTemplateRef<{ start: () => Promise<void> }>(
  "annotatedExport",
);
const packageOpen = ref(false);
const packageApiBase = computed(() =>
  assembly.value
    ? `/api/assemblies/${encodeURIComponent(assembly.value.id)}`
    : "",
);
const packagePreset = computed(() =>
  document.value ? { documentIds: [document.value.id] } : null,
);

interface MoreItem {
  type?: "label";
  label: string;
  description?: string;
  icon?: string;
  to?: string;
  /** A file served by the API, opened in a tab of its own. */
  external?: boolean;
  target?: "_blank";
  disabled?: boolean;
  onSelect?: () => void;
}

// The presenter's answers ------------------------------------------------------

/**
 * What the Secretaría (can.manage) may do with the main presenter's answers
 * to a published document's amendments: publish them before their debate,
 * or take that back while the debate of its agenda item has not started.
 * Nothing once it started: they are public for good.
 */
const positionsAction = computed<"publish" | "unpublish" | null>(() =>
  documentPositionsAction(document.value, writable.value),
);
const positionsBusy = ref(false);

async function setPositionsPublic(value: boolean): Promise<void> {
  const current = document.value;
  if (!current || positionsBusy.value) return;
  positionsBusy.value = true;
  try {
    await api.send(amendmentsUrl.value.replace(/\/amendments$/, "/positions"), {
      method: "PUT",
      body: { public: value, updatedAt: current.updatedAt },
    });
    toast.add({
      title: t(
        value
          ? "document.positions.publishedToast"
          : "document.positions.unpublishedToast",
      ),
      icon: value ? "i-lucide-megaphone" : "i-lucide-eye-off",
    });
    await refreshAll();
  } catch (error) {
    api.notifyError(error, "document.positions.failed");
  } finally {
    positionsBusy.value = false;
  }
}

/**
 * Everything but the one action of the page, in its "Más" menu: the review
 * when nothing waits there, the PDF, the record, and the less usual ways to
 * amend, each with what it does.
 */
const moreItems = computed<MoreItem[][]>(() => {
  // The text selected with a finger, while one is kept (M-051).
  const selection: MoreItem[] = [];
  const excerpt = touchSelectionExcerpt.value;
  if (excerpt) {
    const quote = t("common.content.formatQuote", { text: excerpt });
    if (canAmend.value && isStructured.value && !composing.value) {
      selection.push({
        label: t("workspace.more.amendSelection"),
        description: quote,
        icon: "i-lucide-pencil-line",
        onSelect: () => textActions.value?.amendSelection(),
      });
    }
    if (notes.value?.available) {
      selection.push({
        label: t("notes.addOnSelection"),
        description: quote,
        icon: "i-lucide-sticky-note",
        onSelect: () => textActions.value?.noteSelection(),
      });
    }
  }

  const work: MoreItem[] = [];
  if (showReviewEntry.value && !reviewIsPrimary.value) {
    work.push({
      label: t("workspace.proponentReview.action"),
      icon: "i-lucide-list-checks",
      to: documentPath("revisar"),
    });
  }
  if (showTransactEntry.value) {
    work.push({
      label: t("workspace.more.transactional"),
      icon: "i-lucide-git-merge",
      onSelect: () => startTransactional([]),
    });
  }
  if (positionsAction.value) {
    const publish = positionsAction.value === "publish";
    work.push({
      label: t(
        publish ? "document.positions.publish" : "document.positions.unpublish",
      ),
      description: t(
        publish
          ? "document.positions.publishHint"
          : "document.positions.unpublishHint",
      ),
      icon: publish ? "i-lucide-megaphone" : "i-lucide-eye-off",
      disabled: positionsBusy.value,
      onSelect: () => void setPositionsPublic(publish),
    });
  }

  const text: MoreItem[] = [];
  if (isPublished.value) {
    text.push({
      label: t("workspace.more.consolidated"),
      icon: "i-lucide-file-check",
      to: documentPath("consolidado"),
    });
  }
  // Corrections of form to the approved text, on «Texto consolidado».
  const correctForm = document.value?.can.correctForm;
  if (correctForm && document.value?.consolidatedVersion) {
    text.push({
      label: t(
        correctForm === "direct"
          ? "workspace.formCorrections.edit"
          : "workspace.formCorrections.propose",
      ),
      icon: "i-lucide-spell-check",
      to: `${documentPath("consolidado")}?corregir`,
    });
  }
  // The signed acta de acuerdos stands for its generated PDF; the header's
  // «Acta firmada» opens it.
  if (!document.value?.signedFile && canExportClean.value) {
    text.push({
      label: t("workspace.export.clean"),
      icon: "i-lucide-file-text",
      onSelect: () => void cleanExport.value?.start(),
    });
  }
  if (canDownloadWithAmendments.value) {
    text.push(
      {
        label: t("workspace.more.withAmendments"),
        description: t("workspace.more.withAmendmentsHint"),
        icon: "i-lucide-folder-down",
        onSelect: () => {
          packageOpen.value = true;
        },
      },
      {
        label: t("workspace.export.annotated"),
        description: t("workspace.more.annotatedHint"),
        icon: "i-lucide-file-pen-line",
        onSelect: () => void annotatedExport.value?.start(),
      },
    );
  }
  if (canEditRecord.value) {
    text.push({
      label: t("workspace.editRecord"),
      icon: "i-lucide-file-cog",
      to: documentPath("editar"),
    });
  }

  const ways: MoreItem[] =
    canAmend.value && isStructured.value && !composing.value
      ? [
          { type: "label", label: t("workspace.cta.otherWays") },
          ...otherWays.value,
        ]
      : [];

  return [selection, work, text, ways].filter((group) => group.length > 0);
});
/**
 * The menu's entries, without its group labels. A lone one shows as its own
 * button instead of a menu of one («Otras formas» always holds a label and
 * at least one way, so it never comes down to one).
 */
const moreEntries = computed(() =>
  moreItems.value.flat().filter((item) => item.type !== "label"),
);
/** A lone entry of "Más" as a button of its own. */
function moreButton(item: MoreItem) {
  return {
    label: item.label,
    icon: item.icon,
    to: item.to,
    external: item.external,
    target: item.target,
    disabled: item.disabled,
    onClick: item.onSelect,
  };
}

function blockReference(blockId: string | null | undefined): string | null {
  if (!blockId) return null;
  return blockLabelsOf.text(labels.value.get(blockId));
}

// Panels ------------------------------------------------------------------------

const mobilePane = ref<Pane>("text");
const listTab = ref<ListTab>("all");
/**
 * The view the reader picked for this document, or null for its default: a
 * document its final vote approved opens on that text, «Con lo aprobado»
 * (user's decision of 2026-11-26), any other (rejected, not voted yet, the
 * acta de acuerdos in force) on the original. Worked out from the document,
 * so the server draws the same view the browser takes over. Another
 * document starts again from its own default.
 */
const chosenMode = ref<TextMode | null>(null);
const textMode = computed<TextMode>({
  get: () =>
    chosenMode.value ??
    (finalText.value && !recordInForce.value ? "consolidated" : "original"),
  set: (mode) => {
    chosenMode.value = mode;
  },
});
watch(
  () => document.value?.id ?? null,
  (id, before) => {
    if (before && id !== before) chosenMode.value = null;
  },
);
const includeAccepted = ref(false);

const paneItems = computed(() => [
  {
    label: t("workspace.panes.text"),
    value: "text",
    icon: "i-lucide-file-text",
  },
  {
    label: t("workspace.panes.amendments"),
    value: "amendments",
    icon: "i-lucide-list-checks",
    badge:
      list.listed.value.length > 0
        ? String(list.listed.value.length)
        : undefined,
  },
]);

const TEXT_MODES: TextMode[] = [
  "original",
  "amended",
  "consolidated",
  "compare",
];

/**
 * How to show the text, as visible tabs. The acta in force has no tabs: its
 * toolbar names it, since nothing amends it.
 */
const modeItems = computed(() =>
  TEXT_MODES.map((mode) => ({
    label: t(`workspace.modes.${mode}`),
    value: mode,
  })),
);
watch(
  recordInForce,
  (record) => {
    if (record) textMode.value = "original";
  },
  { immediate: true },
);

function onTextMode(mode: string | number): void {
  // Side by side takes the whole width: the detail would hide it.
  if (mode === "compare" && !compareDiffShown.value) detailOpen.value = false;
}

/**
 * The tab of the view on show, scrolled into its list when the tabs do not
 * fit (a phone), whoever changed the view (a tab, "Ver en el documento").
 * Only the list scrolls sideways: the page never moves for it.
 */
const modeTabs = useTemplateRef<ComponentPublicInstance>("modeTabs");
watch(
  textMode,
  () => {
    const root = unrefElement(modeTabs);
    const list = root?.querySelector<HTMLElement>('[role="tablist"]');
    const active = list?.querySelector<HTMLElement>(
      '[role="tab"][data-state="active"]',
    );
    if (!list || !active) return;
    const box = list.getBoundingClientRect();
    const tab = active.getBoundingClientRect();
    if (tab.left < box.left) list.scrollLeft -= box.left - tab.left;
    else if (tab.right > box.right) list.scrollLeft += tab.right - box.right;
  },
  { flush: "post" },
);
/** On a phone the tabs fade at the side with more of them past it (M-040). */
const modeTabsFade = useScrollFade(
  () =>
    unrefElement(modeTabs)?.querySelector<HTMLElement>('[role="tablist"]') ??
    null,
);

/** "Incluir las aceptadas" only changes the two views of the result. */
const showAcceptedSwitch = computed(
  () =>
    showAcceptedToggle.value &&
    (textMode.value === "consolidated" || textMode.value === "compare"),
);

/** The actor's drafts: corrections asked by the Secretaría, then unsent ones. */
const awaiting = computed(() => amendmentsAwaitingActor(list.mine.value));
const corrections = computed(() => awaiting.value.corrections);

/**
 * "Mías" counts only what waits for the actor (in warning colour when the
 * Secretaría asked for a correction).
 */
const mineWaiting = computed(
  () => corrections.value.length + awaiting.value.drafts.length,
);
const showMineTab = computed(
  () => canAmend.value || list.mine.value.length > 0,
);
/** The actor sees amendments that are not public: offer to filter by review. */
const showReviewFilter = computed(() =>
  list.listed.value.some(isAmendmentPrivate),
);

/**
 * What the Secretaría still has to check or publish in this document, and
 * what it sent back for correction.
 */
const reviewQueue = computed(() => amendmentReviewQueue(list.amendments.value));
const reviewQueueItems = computed(() =>
  (
    [
      {
        filter: "pending_validation",
        count: reviewQueue.value.toValidate,
        icon: "i-lucide-inbox",
        label: t(
          "workspace.reviewQueue.toValidate",
          { count: reviewQueue.value.toValidate },
          reviewQueue.value.toValidate,
        ),
      },
      {
        filter: "validated",
        count: reviewQueue.value.toPublish,
        icon: "i-lucide-eye-off",
        label: t(
          "workspace.reviewQueue.toPublish",
          { count: reviewQueue.value.toPublish },
          reviewQueue.value.toPublish,
        ),
      },
      {
        filter: "correction_requested",
        count: reviewQueue.value.returned,
        icon: "i-lucide-undo-2",
        label: t(
          "workspace.reviewQueue.returned",
          { count: reviewQueue.value.returned },
          reviewQueue.value.returned,
        ),
      },
    ] satisfies {
      filter: AmendmentReviewFilter;
      count: number;
      icon: string;
      label: string;
    }[]
  ).filter((item) => item.count > 0),
);

/** Shows only those amendments, or every one again on a second press. */
function toggleReviewFilter(filter: AmendmentReviewFilter): void {
  const current = list.filters.value.review;
  const review = current === filter ? "any" : filter;
  list.filters.value = {
    ...list.filters.value,
    review,
    // Returned amendments are drafts by other members: a status or member
    // chosen for the normal list would leave this one empty.
    ...(review === "correction_requested"
      ? { statuses: [], memberIds: [] }
      : {}),
  };
}

const panelUi = {
  root: "min-h-0 lg:min-h-0",
  // The body is the containing block of absolute descendants (sr-only text),
  // so they never stretch the panel group and make it scroll on focus. Its
  // children never shrink: a long text overflows this column, and a box
  // that clips (an alert) would be squeezed and cut instead. On a phone it
  // pads less at the sides, so the text keeps its width (M-041).
  body: "relative gap-4 px-3 py-4 sm:p-5 overflow-visible lg:overflow-y-auto *:shrink-0",
};

// Composers ----------------------------------------------------------------------

/**
 * The amendment composer. It takes the whole workspace: the text and the
 * list give way to it and come back as they were when it closes.
 */
const composer = ref<ComposerState | null>(null);
let composerSeq = 0;

/** The transactional composer, in the amendments panel (one composer at a time). */
const transactional = ref<TransactionalState | null>(null);
/** Base blocks the transactional being written rewrites, marked in the text. */
const transactionalPassage = ref<string[]>([]);

const composerDraft = computed(() =>
  composer.value?.draftId
    ? (list.byId.value.get(composer.value.draftId) ?? null)
    : null,
);
const composing = computed(
  () => composer.value !== null || transactional.value !== null,
);

// Folding the header while reading ---------------------------------------------

/**
 * On large screens the text scrolls inside the workspace and the header
 * above it stays, so going down into the text folds the reading bar and the
 * header into one line (the way through, the title and the actions), with
 * an animation, and the text takes their room; starting to go back up
 * unfolds them (`foldOnScroll`). On a narrow screen the page itself scrolls
 * and the header goes up with it.
 */
const TEXT_PANEL_ID = "dashboard-panel-document-workspace-text";
/** How long the fold animates (CommonCollapse), and a little more. */
const FOLD_SETTLE_MS = 350;
const fold = ref<FoldState>(UNFOLDED);
let foldSettlesAt = 0;
const folded = computed(
  () =>
    fold.value.folded &&
    isDesktop.value &&
    isPublished.value &&
    !composing.value,
);
useEventListener(
  workspaceBox,
  "scroll",
  (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (!target.closest(`#${TEXT_PANEL_ID}`)) return;
    const scrollTop = target.scrollTop;
    // The panel grows or shrinks while it animates, which may move the
    // scroll by itself: that is no reader going up or down.
    if (performance.now() < foldSettlesAt) {
      fold.value = settleFold(fold.value, scrollTop);
      return;
    }
    const next = foldOnScroll(
      fold.value,
      scrollTop,
      target.scrollHeight - target.clientHeight,
    );
    if (next.folded !== fold.value.folded) {
      foldSettlesAt = performance.now() + FOLD_SETTLE_MS;
    }
    fold.value = next;
  },
  { capture: true, passive: true },
);
// Another document opens at its top, unfolded.
watch(
  () => document.value?.id,
  () => {
    fold.value = UNFOLDED;
  },
);

/**
 * The last paragraph of the original text the reader rested on, inside the
 * text. On a narrow screen the text scrolls with the page: going back up to
 * the header to press "Presentar enmienda" passes over every paragraph above
 * it, so only a scroll that rests a moment (`READING_REST_MS`) counts.
 */
let lastReadBlockId: string | null = null;
const noteReadingPosition = useDebounceFn(() => {
  const root = textView.value?.root;
  if (!root || composing.value || textMode.value !== "original") return;
  if (!scrolledIntoText(root)) return;
  const known = new Set(base.value.map((block) => block.id));
  lastReadBlockId =
    blockAtReadingTop(root, (id) => known.has(id)) ?? lastReadBlockId;
}, READING_REST_MS);
useEventListener("scroll", noteReadingPosition, {
  capture: true,
  passive: true,
});

/**
 * Where the reader is in the text (`amendStartBlockId`): the first paragraph
 * of the base they have selected, else the one at the top of what they see,
 * unless they went back up to the page's header (then the last one they
 * read). Null when there is none (the editor then opens at the start).
 */
function readingBlockId(): string | null {
  const view = textView.value;
  const root = view?.root ?? null;
  const known = new Set(base.value.map((block) => block.id));
  const isBase = (id: string) => known.has(id);
  const box = workspaceBox.value;
  return amendStartBlockId({
    selected: view?.getSelectedBlockIds().find(isBase) ?? null,
    current: root ? blockAtReadingTop(root, isBase) : null,
    lastRead: lastReadBlockId,
    atHeader: Boolean(
      root &&
      box &&
      root.offsetParent !== null &&
      scrollsWithText(root, box) &&
      !scrolledIntoText(root),
    ),
  });
}

/** The transactional composer takes the amendments panel, over the original text. */
function showComposerPanel(): void {
  detailOpen.value = false;
  textMode.value = "original";
  mobilePane.value = "amendments";
  // The workspace is as tall as the hub's scroll area: bring all of it into
  // view so the composer's action bar is on screen.
  if (isDesktop.value) {
    void nextTick(() =>
      workspaceBox.value?.scrollIntoView({ block: "nearest" }),
    );
  }
}

function openComposer(options: Partial<Omit<ComposerState, "key">>): void {
  closeTransactional();
  detailOpen.value = false;
  composer.value = {
    key: (composerSeq += 1),
    mode: "document",
    startBlockId: null,
    startSelection: null,
    draftId: null,
    draftAuthors: null,
    ...options,
  };
}

/**
 * The real authors of a draft whose own name offices of the CEA only as
 * the generic "CEA": whoever edits a draft sees them one by one in the
 * composer, and only there. Null when the draft's authors are the real
 * ones already; undefined when the read was refused (said in a toast), and
 * the composer then stays closed, since saving would drop those offices.
 */
async function loadDraftAuthors(
  amendment: AmendmentDto,
): Promise<AmendmentComposerAuthorsDto | null | undefined> {
  if (!hidesExecutiveAuthors(amendment.authors)) return null;
  try {
    return await api.get<AmendmentComposerAuthorsDto>(
      `${amendmentsUrl.value}/${amendment.id}/authors`,
    );
  } catch (error) {
    api.notifyError(error, "amendment.composer.authorsFailed");
    return undefined;
  }
}

/** "Proponer una transaccional", on these amendments or picking them there. */
function startTransactional(
  ids: string[],
  originId: string | null = null,
): void {
  if (!canTransact.value) return;
  composer.value = null;
  transactional.value = {
    key: (composerSeq += 1),
    sourceIds: [...ids],
    originId,
  };
  showComposerPanel();
}

/**
 * Include amendments in an existing transactional (user's decision of
 * 2026-11-19): the composer in inclusion mode, starting from `ids` if any,
 * for whoever the transactional's `can.revise` lets (its main author, the
 * Mesa, the Secretaría), never `canTransact`, which governs proposing a new
 * one. Read from `listed`, as the composer's `revise` is.
 */
function startInclusion(
  transactionalId: string,
  ids: string[] = [],
  originId: string | null = null,
): void {
  const target = list.listed.value.find((item) => item.id === transactionalId);
  if (!target?.can.revise) return;
  composer.value = null;
  transactional.value = {
    key: (composerSeq += 1),
    sourceIds: [...ids],
    reviseId: transactionalId,
    originId,
  };
  showComposerPanel();
}

/**
 * From an amendment's detail: the composer gives the focus back to its
 * card.
 */
function onDetailTransact(ids: string[]): void {
  startTransactional(ids, selectedId.value);
}

function onDetailInclude(transactionalId: string, ids: string[] = []): void {
  startInclusion(transactionalId, ids, selectedId.value);
}

function closeTransactional(): void {
  transactional.value = null;
  transactionalPassage.value = [];
}

/**
 * The reader closed the transactional composer (Cancelar, its X, «Cerrar»
 * once sent): the focus goes to the card of the amendment whose detail
 * opened it, else to «Más», which opens one too, else to the list (ACC-4).
 * «Ver la transaccional» closed it already and placed the focus itself.
 */
function onTransactionalClose(): void {
  const state = transactional.value;
  if (!state) return;
  closeTransactional();
  void focusAfterTransactional(state.originId);
}

async function focusAfterTransactional(originId: string | null): Promise<void> {
  if (originId) {
    mobilePane.value = "amendments";
    await restoreListFocus(originId);
    return;
  }
  await nextTick();
  const more =
    globalThis.document?.querySelector<HTMLElement>("[data-more-entry]");
  (more ?? listHeading.value)?.focus();
}

/**
 * Both composers load on demand, with the editor (Lazy*): if that load
 * fails (a deploy replaced the chunk, or the connection dropped), the
 * composer would be an empty space in place of the text, with its own
 * close button never shown. Close it instead and say so; opening it again
 * asks for it again (Vue clears a failed loader; a browser that keeps a
 * failed import still needs a reload), and the new-version notice comes
 * on its own when a deploy was the cause (app/plugins/new-version.client.ts).
 * Matched by the async wrapper's key, which is the open composer's, so
 * nothing else's error closes one.
 */
onErrorCaptured((_error, instance) => {
  const wrapper = instance?.$;
  if (!wrapper || !("__asyncLoader" in wrapper.type)) return;
  const key = wrapper.vnode.key;
  if (key == null) return;
  if (composer.value?.key === key) closeComposer();
  else if (transactional.value?.key === key) closeTransactional();
  else return;
  toast.add({
    id: "composer-load-error",
    title: t("workspace.editorLoadError"),
    description: t("workspace.loadErrorDescription"),
    color: "error",
    icon: "i-lucide-circle-alert",
  });
});

function onTransactionalCreated(amendment: AmendmentDto): void {
  list.upsert(amendment);
  // Its sources now link to it: take the server's view of them too.
  void list.refresh();
}

/** "Ver la transaccional": among the actor's own when their member signs it. */
function onTransactionalView(id: string): void {
  closeTransactional();
  const amendment = list.byId.value.get(id);
  if (
    showMineTab.value &&
    amendment &&
    isAmendmentAuthor(amendment, member.value?.id ?? null)
  ) {
    listTab.value = "mine";
  } else {
    listTab.value = "all";
  }
  selectAmendment(id);
  mobilePane.value = "amendments";
  // Its heading takes the focus (ACC-4): in the panel, or as its slideover
  // opens.
  if (isDesktop.value) void focusDetail();
  else titleOnOpen = mobileDetailOpen.value;
}

/**
 * The primary action: the whole text in an editor, where the reader was.
 * Read before the composer opens, while the text is still on screen.
 */
function startAmendment(): void {
  openComposer({ mode: "document", startBlockId: readingBlockId() });
}

// Private notes -------------------------------------------------------------------

/** The account's private notes on the document (DocumentNotes). */
const notes = useTemplateRef<{
  available: boolean;
  annotate: (blockId: string, span: TextSpan | null) => void;
}>("notes");
const notesUrl = computed(() =>
  amendmentsUrl.value.replace(/\/amendments$/, "/notes"),
);

/**
 * The original text's actions (AmendmentTextActions). On a touch screen
 * the text selected with a finger is kept there (M-051): «Más» offers to
 * amend it and the notes' panel to note it, while there is one.
 */
const textActions = useTemplateRef<{
  touchSelection: { text: string } | null;
  amendSelection: () => void;
  noteSelection: () => void;
  forgetSelection: () => void;
}>("textActions");
const touchSelectionExcerpt = computed(() => {
  const text = textActions.value?.touchSelection?.text;
  return text ? selectionExcerpt(text) : null;
});
watch(
  () => document.value?.id ?? null,
  () => textActions.value?.forgetSelection(),
);

// How long it is open, for the statistics (only once it is published).
useDocumentReading(() =>
  document.value?.status === "published"
    ? amendmentsUrl.value.replace(/\/amendments$/, "/reading")
    : null,
);
// Reaching the end of its text marks the document read.
const textEnd = useTemplateRef<HTMLElement>("textEnd");
// The control sheet's observations about it, for whoever reads the sheet:
// the notes panel and each amendment's detail show them.
provideSheetObservations(() => document.value?.id);
useAutoReadMark("document", () => document.value?.id, textEnd);

/**
 * A document opens at its top. Below lg, and for a PDF on any screen, the
 * page scrolls in the hub's scroll area, which outlives it: opened from the
 * end of another one (the reading bar's arrows after the text) it would
 * keep that offset, partway into the text or at its end, where the end
 * would be in view at once and mark it read unread. Done on mounting, before
 * the end can be seen, and ahead of what lands on an amendment.
 */
const pageRoot = useTemplateRef<HTMLElement>("pageRoot");
onMounted(() => {
  watch(
    () => document.value?.id,
    (id) => {
      const root = pageRoot.value;
      if (id && root) scrollParentOf(root)?.scrollTo({ top: 0 });
    },
    { immediate: true, flush: "post" },
  );
});

/** Their marks go on the original text only: the other views show another. */
function notesRoot(): HTMLElement | null {
  return textMode.value === "original" && !composer.value
    ? (textView.value?.root ?? null)
    : null;
}
/** "Ver en el texto": the original text, at the note's paragraph. */
function showNoteBlock(blockId: string): void {
  textMode.value = "original";
  mobilePane.value = "text";
  void nextTick(() => textView.value?.scrollToBlock(blockId, { focus: true }));
}

/** A block of the published text, the only ones an amendment acts on. */
function isBaseBlock(id: string): boolean {
  return base.value.some((block) => block.id === id);
}

/**
 * "Hacer enmienda aquí", in the menu of a right click on the text
 * (AmendmentTextActions): the editor opens there, with that text selected.
 */
function startAmendmentAt(blockId: string, span: TextSpan | null): void {
  if (!canAmend.value || composing.value) return;
  openComposer({
    mode: "document",
    startBlockId: blockId,
    startSelection: span,
  });
}

/**
 * The composer took the focus with it: it goes to the button that opens
 * one, back in the header, or else to the list.
 */
async function focusAfterComposer(): Promise<void> {
  await nextTick();
  const entry =
    globalThis.document?.querySelector<HTMLElement>("[data-amend-entry]");
  (entry ?? listHeading.value)?.focus();
}

/**
 * The amendment that takes the composer's place gets the focus, on its
 * heading. On narrow screens it opens in a slideover, which takes it itself.
 */
async function focusDetail(): Promise<void> {
  await nextTick();
  desktopDetail.value?.focusHeading();
}

function closeComposer(): void {
  composer.value = null;
  void focusAfterComposer();
}

/** Loads the stored draft into a fresh composer (after a save conflict). */
async function reloadComposer(): Promise<void> {
  const key = composer.value?.key;
  await refreshAll();
  const current = composer.value;
  // Closed, or another composer opened meanwhile: leave that one alone.
  if (!current || current.key !== key) return;
  // A refusal for the document or the assembly: reloading would not help.
  if (
    !isPublished.value ||
    document.value?.finalVote ||
    assembly.value?.status === "closed"
  ) {
    composer.value = null;
    void focusAfterComposer();
    return;
  }
  const stored = current.draftId ? list.byId.value.get(current.draftId) : null;
  if (current.draftId && stored?.status !== "draft") {
    // Presented, withdrawn or deleted meanwhile: show it instead, if visible.
    composer.value = null;
    if (stored) {
      selectAmendment(stored.id);
      void focusDetail();
    } else {
      void focusAfterComposer();
    }
    return;
  }
  const draftAuthors = stored ? await loadDraftAuthors(stored) : null;
  // Closed, or another composer opened, while the authors were read.
  if (composer.value?.key !== key) return;
  if (draftAuthors === undefined) {
    composer.value = null;
    void focusAfterComposer();
    return;
  }
  composer.value = { ...current, draftAuthors, key: (composerSeq += 1) };
}

function onComposerSaved(amendment: AmendmentDto): void {
  list.upsert(amendment);
  if (composer.value) composer.value.draftId = amendment.id;
}

/** Sent to the Secretaría: show it among the actor's own, with its state. */
function onComposerSubmitted(amendment: AmendmentDto): void {
  list.upsert(amendment);
  composer.value = null;
  listTab.value = "mine";
  selectAmendment(amendment.id);
  void focusDetail();
}

/**
 * The other ways to amend, in the "Más" menu, with a sentence that says what
 * each does: one word changed everywhere.
 */
const otherWays = computed(() => [
  {
    label: t("workspace.cta.global"),
    description: t("workspace.cta.globalHint"),
    icon: "i-lucide-replace-all",
    onSelect: () => openComposer({ mode: "global" }),
  },
]);

// Amendment detail -----------------------------------------------------------------

const selectedId = ref<string | null>(null);
const detailOpen = ref(false);
const listHeading = useTemplateRef<HTMLElement>("listHeading");
/** The detail in the amendments panel (wide screens). */
const desktopDetail = useTemplateRef<{ focusHeading: () => void }>(
  "desktopDetail",
);
/** The detail in the slideover (narrow screens). */
const mobileDetail = useTemplateRef<{ focusHeading: () => void }>(
  "mobileDetail",
);
/**
 * «Ver la transaccional» on a narrow screen: its slideover opens on its
 * heading, not on its first button.
 */
let titleOnOpen = false;
const mobileDetailContent = {
  onOpenAutoFocus: (event: Event) => {
    if (!titleOnOpen) return;
    titleOnOpen = false;
    const detail = mobileDetail.value;
    if (!detail) return;
    event.preventDefault();
    detail.focusHeading();
  },
};
/**
 * Where the selected card sat in the list it was picked from, so focus can
 * go to its neighbour when it leaves the list (sent back for correction,
 * deleted).
 */
let selectedIndex = -1;

const selectedAmendment = computed(() =>
  selectedId.value ? (list.byId.value.get(selectedId.value) ?? null) : null,
);

/** Ids of the cards in the list on screen, in order. */
function shownIds(): string[] {
  if (listTab.value === "mine" && showMineTab.value) {
    return list.mine.value.map((amendment) => amendment.id);
  }
  return list.groups.value.flatMap((group) =>
    group.amendments.map((amendment) => amendment.id),
  );
}

/**
 * Gives focus back to the list once the detail is gone: the same card, its
 * neighbour, or the pressed chip. A slideover returns focus by itself, unless
 * the card it came from left the list.
 */
async function restoreListFocus(id: string | null): Promise<void> {
  await nextTick();
  const box = workspaceBox.value;
  if (!box) return;
  const cards = [
    ...box.querySelectorAll<HTMLElement>("[data-amendment-card]"),
  ].filter((card) => card.offsetParent !== null);
  const target =
    cards.find((card) => card.dataset.amendmentCard === id) ??
    (selectedIndex >= 0
      ? cards[Math.min(selectedIndex, cards.length - 1)]
      : undefined) ??
    box.querySelector<HTMLElement>(
      '[data-amendment-chip][aria-pressed="true"]',
    ) ??
    listHeading.value;
  target?.focus();
}

/**
 * Narrow screens: the amendment "Ver en el documento" was pressed on. Its
 * change takes the focus once the detail's slideover has closed, which is
 * when the slideover stops holding it.
 */
let locateAfterClose: AmendmentDto | null = null;

function onSlideoverClosed(): void {
  titleOnOpen = false;
  const located = locateAfterClose;
  locateAfterClose = null;
  if (located) {
    // The list is hidden behind the text: nothing there can take the focus.
    scrollToAmendment(located, { focus: true });
    return;
  }
  const active = globalThis.document?.activeElement;
  if (!active || active === globalThis.document.body) {
    void restoreListFocus(selectedId.value);
  }
}

/**
 * Where a draft of «Mías» acts, as its detail says it («Artículo 3 ·
 * Párrafo 2»): its first change in the order of the text (UXM-11). Null
 * for anything but a draft.
 */
function mineWhere(amendment: AmendmentDto): string | null {
  if (amendment.status !== "draft") return null;
  const id = firstTouchedBlockId(amendment.ops, base.value);
  return blockLabelsOf.text(id === null ? undefined : labels.value.get(id));
}

/** To the amendment's first change, in the order of the text. */
function scrollToAmendment(
  amendment: AmendmentDto,
  options: { focus?: boolean } = {},
): void {
  const first = firstTouchedBlockId(amendment.ops, base.value);
  if (!first) return;
  void nextTick(() => textView.value?.scrollToBlock(first, options));
}

/** "Contenido" and "Forma": how many of each the list holds. */
/** "Contenido" and "Forma" leave the withdrawn ones to "Retiradas". */
const withdrawnTotal = computed(
  () =>
    list.listed.value.filter((amendment) => amendment.status === "withdrawn")
      .length,
);
const kindTotals = computed(() => {
  const content = list.listed.value.filter(
    (amendment) =>
      amendment.status !== "withdrawn" &&
      CONTENT_AMENDMENT_KINDS.includes(amendment.kind),
  ).length;
  return {
    content,
    formal: list.listed.value.length - withdrawnTotal.value - content,
  };
});

function selectAmendment(
  id: string,
  options: { fromText?: boolean } = {},
): void {
  selectedId.value = id;
  // One the kind chip hides (a "de forma" one under "Contenido") shows with
  // every kind, so the list and its previous and next keep it.
  const chosen = list.byId.value.get(id);
  if (chosen) {
    list.filters.value = revealAmendmentKind(list.filters.value, chosen);
  }
  if (composing.value) return;
  if (!options.fromText) selectedIndex = shownIds().indexOf(id);
  detailOpen.value = true;
  // The text keeps its view: it only moves to where the amendment acts.
  const amendment = list.byId.value.get(id);
  if (amendment && !options.fromText && isDesktop.value) {
    scrollToAmendment(amendment);
  }
}

/**
 * "Ver en el documento": the amendment over the full text, scrolled to its
 * change. On narrow screens the detail closes and the text pane shows.
 */
function showInDocument(amendment: AmendmentDto): void {
  selectedId.value = amendment.id;
  textMode.value = "amended";
  if (!isDesktop.value) {
    locateAfterClose = detailOpen.value ? amendment : null;
    detailOpen.value = false;
    mobilePane.value = "text";
  }
  scrollToAmendment(amendment);
}

/** Where the open amendment sits in the list on screen, and its neighbours. */
const detailNav = computed(() =>
  amendmentNeighbours(shownIds(), selectedId.value),
);

function closeDetail(): void {
  const inPanel = showDesktopDetail.value;
  detailOpen.value = false;
  if (inPanel) void restoreListFocus(selectedId.value);
}

function onDetailRemoved(id: string): void {
  const inPanel = showDesktopDetail.value;
  list.remove(id);
  if (selectedId.value === id) selectedId.value = null;
  detailOpen.value = false;
  if (inPanel) void restoreListFocus(null);
}

/** "Ver qué corregir": the first correction, among the actor's own. */
function openCorrections(): void {
  const first = corrections.value[0];
  if (!first) return;
  listTab.value = "mine";
  selectAmendment(first.id);
  mobilePane.value = "amendments";
}

/**
 * On arrival, `?enmienda=<id>` opens that amendment (a draft of the
 * actor's own in "Mis enmiendas"; one sent back for correction they cannot
 * edit in "Todas", under "Devueltas para corregir"),
 * `?transaccional=<id>,<id>` the transactional composer
 * on those amendments (the ones that can still be combined),
 * `?enmendar=<block>` the amendment editor at that paragraph, for whoever
 * may amend (asked once: it leaves the address), and `?enmiendas=sin-leer`
 * the list with only what is left to read. Client only:
 * whether the detail opens in the panel or in a slideover depends on the
 * screen width.
 */
let landed = false;
function landOnAmendment(): void {
  if (landed || !list.data.value || !document.value) return;
  landed = true;
  const transact = route.query.transaccional;
  if (typeof transact === "string" && canTransact.value) {
    startTransactional(
      transact.split(",").filter((id) => {
        const amendment = list.byId.value.get(id);
        // One a transactional already replaced: the composer combines
        // the one that stands in for it, and says so.
        return (
          amendment !== undefined &&
          (transactionalSourceEligible(amendment) ||
            transactionalStandIn(amendment, list.byId.value) !== null)
        );
      }),
    );
    return;
  }
  const amend = route.query[DOCUMENT_AMEND_QUERY];
  if (typeof amend === "string") {
    void router.replace({
      query: {
        ...route.query,
        [DOCUMENT_AMEND_QUERY]: undefined,
        [DOCUMENT_AMEND_SELECTION_QUERY]: undefined,
      },
    });
    if (canAmend.value && isStructured.value) {
      const known = isBaseBlock(amend);
      const span = known
        ? parseAmendSelection(
            amend,
            route.query[DOCUMENT_AMEND_SELECTION_QUERY],
          )
        : null;
      openComposer({
        mode: "document",
        startBlockId: known ? amend : null,
        startSelection: span && isBaseBlock(span.end.blockId) ? span : null,
      });
      return;
    }
  }
  if (route.query[DOCUMENT_AMENDMENTS_QUERY] === DOCUMENT_AMENDMENTS_UNREAD) {
    list.filters.value = applyAmendmentQuickFilter(
      list.filters.value,
      "unread",
    );
    listTab.value = "all";
    mobilePane.value = "amendments";
    // Shown for this visit, whatever the reader chose before.
    amendmentsHidden.value = false;
  }
  const wanted = route.query.enmienda;
  const id = typeof wanted === "string" ? wanted : null;
  const target = id ? list.byId.value.get(id) : undefined;
  if (!target) return;
  const isTarget = (amendment: AmendmentDto) => amendment.id === target.id;
  if (target.status === "draft" && list.mine.value.some(isTarget)) {
    listTab.value = "mine";
  } else if (list.returned.value.some(isTarget)) {
    // Set before selecting, which reads the list on screen.
    listTab.value = "all";
    list.filters.value = {
      ...list.filters.value,
      review: "correction_requested",
    };
  }
  selectAmendment(target.id);
  mobilePane.value = "amendments";
}
onMounted(() => {
  watch([() => list.data.value, () => document.value], landOnAmendment, {
    immediate: true,
  });
});

/** The draft whose authors "Editar" is reading, so a second click waits. */
let editOpening: string | null = null;
let editSeq = 0;

async function onDetailEdit(amendment: AmendmentDto): Promise<void> {
  if (editOpening === amendment.id) return;
  const seq = (editSeq += 1);
  editOpening = amendment.id;
  let draftAuthors: AmendmentComposerAuthorsDto | null | undefined;
  try {
    draftAuthors = await loadDraftAuthors(amendment);
  } finally {
    if (editSeq === seq) editOpening = null;
  }
  // While the authors were read the reader opened a composer, asked to edit
  // another draft or moved to another amendment: leave that alone.
  if (editSeq !== seq || composing.value || selectedId.value !== amendment.id) {
    return;
  }
  if (draftAuthors === undefined) return;
  openComposer({ draftId: amendment.id, draftAuthors });
}

const showDesktopDetail = computed(
  () =>
    isDesktop.value &&
    detailOpen.value &&
    !composing.value &&
    selectedAmendment.value !== null,
);
const mobileDetailOpen = computed({
  get: () =>
    !isDesktop.value &&
    detailOpen.value &&
    !composing.value &&
    selectedAmendment.value !== null,
  set: (open: boolean) => {
    if (!open) detailOpen.value = false;
  },
});

/**
 * "Original y resultado" on a wide screen, with no amendment or composer
 * open: the text takes the whole workspace so the two columns fit side by
 * side. Opening an amendment or a composer brings the list back.
 */
const wideCompare = computed(
  () =>
    isDesktop.value &&
    compareColumns.value &&
    !composing.value &&
    !detailOpen.value,
);

/**
 * "Comparar" as one text with the changes marked on it (struck and added)
 * instead of the two columns. Remembered per browser.
 */
const compareDiff = useLocalStorage<boolean>("document-compare-diff", false, {
  initOnMounted: true,
});
/**
 * The same choice below lg, kept apart and on by default (M-047): there the
 * two texts stack, one after the other, and a phone would scroll the whole
 * document twice. "Cambios marcados" in «Vista» still brings the two texts.
 */
const compareDiffNarrow = useLocalStorage<boolean>(
  "document-compare-diff-narrow",
  true,
  { initOnMounted: true },
);
/** "Comparar" as one text with the changes marked, at the width on show. */
const compareDiffShown = computed({
  get: () => (isDesktop.value ? compareDiff.value : compareDiffNarrow.value),
  set: (diff: boolean) => {
    if (isDesktop.value) compareDiff.value = diff;
    else compareDiffNarrow.value = diff;
  },
});
/** "Comparar" in its two columns, original and result. */
const compareColumns = computed(
  () => textMode.value === "compare" && !compareDiffShown.value,
);
/**
 * The amendments list hidden by the reader on a wide screen, so the text
 * takes the whole workspace. Remembered per browser, like the home folds.
 * Opening an amendment (a card, a mark in the text, a link) brings it back.
 * A document without amendments starts with it hidden (noAmendments).
 */
const AMENDMENTS_HIDDEN_KEY = "document-workspace-amendments-hidden";
const amendmentsHidden = ref(false);

onMounted(() => {
  // A link that asks for the list shows it.
  if (route.query[DOCUMENT_AMENDMENTS_QUERY] === DOCUMENT_AMENDMENTS_UNREAD) {
    return;
  }
  try {
    amendmentsHidden.value =
      window.localStorage.getItem(AMENDMENTS_HIDDEN_KEY) === "1";
  } catch {
    // No storage (private mode, blocked): the list starts shown.
  }
});

function setAmendmentsHidden(hidden: boolean): void {
  if (amendmentsHidden.value === hidden) return;
  amendmentsHidden.value = hidden;
  try {
    window.localStorage.setItem(AMENDMENTS_HIDDEN_KEY, hidden ? "1" : "0");
  } catch {
    // Not remembered; the list still hides and shows.
  }
}

/**
 * A document without amendments (once the list has loaded) starts with the
 * list hidden, whatever the reader chose elsewhere: there is nothing in it.
 * Opening it there lasts this visit only and is not remembered.
 */
// Only once mounted, like the stored choice: decided while hydrating, the
// panel would keep the server's classes (Vue does not patch them then).
const noAmendments = computed(
  () =>
    mounted.value &&
    Boolean(list.data.value) &&
    list.amendments.value.length === 0,
);
const emptyListOpened = ref(false);

/** Hiding the list closes the amendment open in it too. */
function toggleAmendments(): void {
  if (noAmendments.value) {
    emptyListOpened.value = !emptyListOpened.value;
    return;
  }
  if (amendmentsHidden.value) {
    setAmendmentsHidden(false);
    return;
  }
  detailOpen.value = false;
  setAmendmentsHidden(true);
}

watch(detailOpen, (open) => {
  if (open) setAmendmentsHidden(false);
});

/**
 * The list hidden (by the reader, or because the document has no
 * amendments), while nothing in it asks to be seen.
 */
const listHidden = computed(
  () =>
    isDesktop.value &&
    !composing.value &&
    (noAmendments.value ? !emptyListOpened.value : amendmentsHidden.value),
);
/** The text alone in the workspace: "Original y resultado", or the list hidden. */
const textOnly = computed(() => wideCompare.value || listHidden.value);
/** The hide/show button, on wide screens and outside "Original y resultado". */
const showAmendmentsToggle = computed(
  () => isDesktop.value && !wideCompare.value && !composing.value,
);

const textPanelClass = computed(() =>
  [
    mobilePane.value === "text" ? "flex" : "hidden lg:flex",
    textOnly.value ? "lg:w-full lg:not-last:border-e-0" : "",
  ].join(" "),
);
const amendmentsPanelClass = computed(() =>
  [
    mobilePane.value === "amendments" ? "flex" : "hidden lg:flex",
    textOnly.value ? "lg:hidden" : "",
  ].join(" "),
);
/**
 * Outside «Original y resultado», whose two columns need the whole width,
 * the text keeps the editor's measure (`reading-measure`, main.css: 70ch of
 * the content's font, from the text's start; a table of six columns or more
 * takes the whole box). Alone and wide, its box is 52rem, centred by the
 * body's padding, instead of running edge to edge. With an index the left
 * padding leaves its marks room apart from the text.
 */
const textPanelUi = computed(() => {
  const extra =
    listHidden.value && !compareColumns.value
      ? "lg:px-[max(2.75rem,calc((100%_-_52rem)/2))]"
      : textOutline.value.length > 1
        ? "lg:ps-11"
        : "";
  // Below lg the index floats over the last lines: room for it (M-045).
  // Important, so `sm:p-5` never wins it back between sm and lg.
  const outlineRoom = textOutline.value.length > 1 ? "max-lg:pb-16!" : "";
  return {
    ...panelUi,
    body: [
      panelUi.body,
      extra,
      outlineRoom,
      compareColumns.value ? "" : "reading-measure",
    ]
      .filter(Boolean)
      .join(" "),
  };
});
/**
 * The index in the text's left margin. With the list hidden the text sits
 * centred in a wide margin, so on large screens the index steps further away
 * from it (the margin is at least 5rem from xl and 13rem from 2xl); beside
 * the list, or on smaller screens, it keeps close.
 */
const outlineRailClass = computed(() =>
  listHidden.value && !compareColumns.value
    ? "-ms-9 xl:-ms-14 2xl:-ms-20"
    : "-ms-9",
);

/** Our own Back out of the detail's entry, until the router lands. */
let leavingDetailEntry = false;

/**
 * The open amendment in the address (`?enmienda=<id>`), so its link can be
 * shared. On a narrow screen, opening it from the page (a card, a mark in
 * the text, «Ver la transaccional», «Ver qué corregir») adds one entry to
 * the browser's history, marked as this page's in `history.state`
 * (`-detailEntry.ts`; UXM-7, user's decision of 2026-12-09), so Back closes
 * the slideover and leaves the list where it was. «Anterior», «Siguiente»
 * and the links between amendments replace it inside that entry (the router
 * keeps the mark), and closing the detail any other way goes back out of
 * the entry. A detail opened from a link, or on a wide screen, keeps
 * replacing, and closing it never leaves the page. The watcher below is not
 * run on arrival, so the query that opens an amendment is read first.
 */
function writeDetailQuery(id: string | null, previous: string | null): void {
  const current =
    typeof route.query.enmienda === "string" ? route.query.enmienda : null;
  const owned =
    import.meta.client && ownsDetailEntry(window.history.state, route.path);
  const write = detailEntryWrite({
    id,
    previous,
    current,
    owned,
    narrow: !isDesktop.value,
  });
  if (write === "none") return;
  if (write === "back") {
    leavingDetailEntry = true;
    // The watcher on ?enmienda clears the flag when it lands, but stays
    // silent when the entry it lands on carries the same ?enmienda (a stale
    // one): then clear it here, or the address would stop following.
    const off = router.afterEach((to, from) => {
      off();
      if (leavingDetailEntry && to.query.enmienda === from.query.enmienda) {
        leavingDetailEntry = false;
        writeDetailQuery(detailOpen.value ? selectedId.value : null, null);
      }
    });
    router.back();
    return;
  }
  const query = {
    ...route.query,
    transaccional: undefined,
    enmienda: id ?? undefined,
  };
  if (write === "push") {
    void router.push({ query, state: { [DETAIL_ENTRY_STATE]: route.path } });
    return;
  }
  void router.replace({ query });
}

watch(
  () => (detailOpen.value ? selectedId.value : null),
  (id, previous) => {
    if (leavingDetailEntry) return;
    writeDetailQuery(id, previous ?? null);
  },
);

/**
 * Back, Forward or a link to the page itself: the detail follows the
 * address. Back out of the detail's entry closes it; Forward into one
 * reopens its amendment; after our own Back, what was opened meanwhile is
 * written again as a new entry.
 */
watch(
  () => route.query.enmienda,
  (wanted) => {
    if (leavingDetailEntry) {
      leavingDetailEntry = false;
      writeDetailQuery(detailOpen.value ? selectedId.value : null, null);
      return;
    }
    const id = typeof wanted === "string" ? wanted : null;
    if (id === null) {
      if (detailOpen.value) detailOpen.value = false;
      return;
    }
    if (detailOpen.value && selectedId.value === id) return;
    if (!composing.value && list.byId.value.has(id)) selectAmendment(id);
    else if (detailOpen.value) detailOpen.value = false;
    // Nothing to close: the address would keep an amendment nobody sees.
    else writeDetailQuery(null, null);
  },
);

const relationCandidates = computed(() =>
  list.listed.value.filter((amendment) => amendment.id !== selectedId.value),
);

/**
 * The lines in the margin of the original text, on the paragraphs undecided
 * amendments act on. On unless the reader turned them off; remembered per
 * browser.
 */
const marginMarkers = useLocalStorage<boolean>(
  "document-margin-amendments",
  true,
  { initOnMounted: true },
);
const hasMarkers = computed(() => Object.keys(list.markers.value).length > 0);
const showMarkersSwitch = computed(
  () => textMode.value === "original" && hasMarkers.value,
);
/**
 * While the original carries its margin lines, every view of one column
 * keeps their room at the start (ContentView's `gutter`), so the text does
 * not jump sideways when the view changes (M-041). Side by side does not:
 * its two columns need the width.
 */
const textGutter = computed(() => marginMarkers.value && hasMarkers.value);

/** Markers count the listed amendments: filter those, not the returned ones. */
function onMarkerClick(blockId: string): void {
  const { review, kinds } = list.filters.value;
  list.filters.value = {
    ...list.filters.value,
    blockId,
    review: review === "correction_requested" ? "any" : review,
    // A marker counts every kind: the paragraph's list shows them all.
    kinds: amendmentKindChipOf(kinds) ? [] : kinds,
  };
  listTab.value = "all";
  detailOpen.value = false;
  mobilePane.value = "amendments";
  setAmendmentsHidden(false);
}

// Text views -----------------------------------------------------------------------

const amendedAnnotated = computed(() => {
  const amendment = selectedAmendment.value;
  if (!amendment || amendment.ops.length === 0 || base.value.length === 0) {
    return null;
  }
  if (validateOps(base.value, amendment.ops).length > 0) return null;
  return consolidate(base.value, [{ id: amendment.id, ops: amendment.ops }])
    .annotated;
});

const selectedOverlaps = computed(() =>
  selectedId.value ? (list.overlaps.value.get(selectedId.value) ?? []) : [],
);

const overlapBlockIds = computed(() => {
  const amendment = selectedAmendment.value;
  if (!amendment) return [];
  const own = new Set(touchedBlockIds(amendment.ops));
  const ids = new Set<string>();
  for (const overlap of selectedOverlaps.value) {
    const other = list.byId.value.get(overlap.id);
    if (!other) continue;
    for (const id of touchedBlockIds(other.ops)) {
      if (own.has(id)) ids.add(id);
    }
  }
  return [...ids];
});

const consolidation = computed(() =>
  base.value.length > 0
    ? consolidateApproved(
        base.value,
        consolidationInputs(
          list.amendments.value,
          includeAccepted.value && showAcceptedToggle.value,
        ),
        { wordings: list.wordings.value },
      )
    : null,
);
/** Passages the Mesa has not worded yet, while the text is not final. */
const pendingPassages = computed(
  () =>
    consolidation.value?.passages.filter(
      (passage) => passage.status === "pending",
    ) ?? [],
);
/**
 * Passages the final vote left pending conciliation (user's decisions of
 * 2026-11-21): marked in the text, which is never read as final meanwhile.
 */
const { codes: joinedPendingCodes, marks: pendingMarksOf } =
  usePendingConciliation();
const conciliation = computed(
  () => document.value?.consolidatedVersion?.pendingPassages ?? [],
);
const pendingMarks = computed(() =>
  pendingMarksOf(document.value?.consolidatedVersion, list.labelOf),
);
/**
 * Approved amendments the voted text could not apply (user's decision of
 * 2026-12-09): listed until a correction of form incorporates them, and the
 * text is never read as final meanwhile. Before the vote, what the live
 * consolidation cannot apply.
 */
const unapplied = computed(
  () => document.value?.consolidatedVersion?.unappliedAmendments ?? [],
);
const shownConflicts = computed(() =>
  finalText.value ? unapplied.value : (consolidation.value?.conflicts ?? []),
);
/**
 * The approved text as shown: its approval line filled in from the final
 * vote, as the PDF writes it (approvalFill.ts). The original keeps it as
 * written.
 */
const approvalFill = computed(() =>
  screenApprovalFill(document.value?.finalVote, assembly.value),
);
/**
 * The text in force once corrected in form after the vote (user's report of
 * 2026-11-26): «Con lo aprobado» shows it as stored, as «Texto consolidado»
 * does, since the amendments' marks belong to the voted text and would leave
 * the corrections out. Null while the text in force is still the one the
 * approved amendments give.
 */
const correctedFinal = computed(() =>
  finalText.value &&
  document.value?.consolidatedVersion?.replacesVersionId &&
  !sameBlocks(finalText.value, consolidation.value?.blocks)
    ? withFilledApprovalLine(finalText.value, approvalFill.value)
    : null,
);
const shownAnnotated = computed(() =>
  withFilledApprovalLineAnnotated(
    consolidation.value?.annotated ?? [],
    approvalFill.value,
  ),
);
const compareBlocks = computed(() =>
  withFilledApprovalLine(
    finalText.value ?? consolidation.value?.blocks ?? [],
    approvalFill.value,
  ),
);

// PDF pages -----------------------------------------------------------------------
// «pág. N» as the package's PDFs print it (user's decisions of 2026-11-21):
// the consolidated PDF's in «Con lo aprobado» once voted; the original's
// everywhere else, on its own blocks (an inserted one has none).

const { pages: pdfPages } = useDocumentPages(() =>
  documentPagesTarget(assembly.value?.id, document.value),
);
const consolidatedPagesShown = computed(
  () =>
    (textMode.value === "consolidated" && Boolean(finalText.value)) ||
    (textMode.value === "original" && Boolean(recordInForce.value)),
);
const basePages = computed(() =>
  contentPages(pdfPages.value?.base, document.value?.baseVersion),
);
const textPages = computed(() =>
  consolidatedPagesShown.value
    ? contentPages(
        pdfPages.value?.consolidated,
        document.value?.consolidatedVersion,
      )
    : basePages.value,
);
const textPageTotal = computed(
  () =>
    (consolidatedPagesShown.value
      ? pdfPages.value?.consolidated?.total
      : pdfPages.value?.base?.total) ?? 0,
);
/** The page the original's column of «lado a lado» is read at. */
const sidePage = ref<number | null>(null);
const textPage = computed(() => {
  if (!textPages.value) return null;
  if (compareColumns.value) return sidePage.value;
  return textView.value?.currentPage ?? null;
});
/**
 * "Incluir las aceptadas" previews the amendments the main presenter accepted
 * as if approved. Under the "incorporate" rule accepting already approves
 * them, so there is nothing to add.
 */
const showAcceptedToggle = computed(() =>
  documentShowsAcceptedToggle(document.value, Boolean(finalText.value)),
);

/** The passage a transactional being written rewrites, marked in the text. */
const originalSelected = computed(() =>
  transactional.value ? transactionalPassage.value : [],
);

const fallbackText = computed(
  () => document.value?.workingVersion?.blocks ?? null,
);

// Live list announcement --------------------------------------------------------------

/**
 * Empty only while the skeleton shows: a full reload (a reconnection's poll,
 * an event that is not partial) leaves the count as it was, so it is not
 * announced again (ACC-ENM-5).
 */
const listAnnouncement = computed(() =>
  list.pending.value && list.amendments.value.length === 0
    ? ""
    : t(
        "amendment.list.count",
        { count: list.filtered.value.length },
        list.filtered.value.length,
      ),
);

const filteredBlockLabel = computed(() =>
  blockReference(list.filters.value.blockId),
);
</script>

<template>
  <div ref="pageRoot" class="flex flex-col gap-4 lg:min-h-0 lg:flex-1">
    <!-- On large screens this root fills the hub body, so the workspace
         below takes what the header leaves and the page never scrolls
         besides the text. min-h-0: its size comes from the body, never from
         the text inside. -->
    <!-- Loading, then the error, then the document. No comment goes
         between the branches of a v-if chain: in development Vue folds it
         into the next branch, on the client only, and hydration breaks. -->
    <div v-if="pending" class="flex flex-col gap-4" role="status">
      <span class="sr-only">{{ t("workspace.loading") }}</span>
      <USkeleton aria-hidden="true" class="h-4 w-32" />
      <USkeleton aria-hidden="true" class="h-8 w-3/4 max-w-xl" />
      <USkeleton aria-hidden="true" class="h-12 w-full" />
      <div class="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <USkeleton aria-hidden="true" class="h-[28rem] w-full" />
        <USkeleton
          aria-hidden="true"
          class="hidden h-[28rem] w-full lg:block"
        />
      </div>
    </div>
    <CommonEmptyState
      v-else-if="!document || !assembly"
      :icon="
        errorStatusCode === 404
          ? 'i-lucide-file-question'
          : 'i-lucide-cloud-off'
      "
      :title="
        errorStatusCode === 404
          ? t('workspace.notFound')
          : t('workspace.loadError')
      "
      :description="
        errorStatusCode === 404
          ? t('workspace.notFoundDescription')
          : t('workspace.loadErrorDescription')
      "
    >
      <!-- The way back is the breadcrumb row, above -->
      <template v-if="errorStatusCode !== 404" #action>
        <UButton
          icon="i-lucide-refresh-ccw"
          :label="t('workspace.retry')"
          @click="refreshAll"
        />
      </template>
    </CommonEmptyState>

    <template v-else>
      <!-- Reading the documents one after another, and "Marcar como leído" -->
      <!-- Not while an amendment is being written: it takes the page. -->
      <!-- Folded while reading (`folded`), animated: this bar goes up
           (its margin cancels the page's gap) and its way through comes in
           before the title, so the title and the actions keep one line. -->
      <DocumentReadBar
        v-if="!composing"
        :document="document"
        :hidden="folded"
        :class="{ '-mb-4': folded }"
      />

      <DocumentHeader
        :document="document"
        :assembly="assembly"
        :edit-to="canEditDraft ? documentPath('editar') : null"
        :show-kind="false"
        :show-reference="false"
        :folded="folded"
        details-card
      >
        <template v-if="!composing && isDesktop" #lead>
          <DocumentReadBar :document="document" compact :hidden="!folded" />
        </template>
        <div class="flex flex-col items-start gap-1.5 sm:items-end">
          <div class="flex flex-wrap items-center gap-2">
            <!-- The presenter's review, only while something waits for the
                 presenter; otherwise it is in "Más". -->
            <UButton
              v-if="reviewIsPrimary"
              :to="documentPath('revisar')"
              icon="i-lucide-list-checks"
              :label="t('workspace.proponentReview.action')"
              :aria-label="
                reviewBacklog.total > 0
                  ? t(
                      'workspace.proponentReview.actionCount',
                      { count: reviewBacklog.total },
                      reviewBacklog.total,
                    )
                  : undefined
              "
            >
              <template v-if="reviewBacklog.total > 0" #trailing>
                <UBadge
                  :label="String(reviewBacklog.total)"
                  color="neutral"
                  variant="solid"
                  size="md"
                  class="tabular-nums"
                  aria-hidden="true"
                />
              </template>
            </UButton>
            <!-- Primary, unless the presenter's review is pending. Else, a
                 presented document waits for the Secretaría: its button
                 says what it does there. -->
            <UButton
              v-if="canAmend && isStructured && !composing"
              data-amend-entry
              icon="i-lucide-pencil-line"
              :variant="reviewIsPrimary ? 'outline' : 'solid'"
              :label="t('workspace.cta.present')"
              @click="startAmendment"
            />
            <UButton
              v-else-if="canEditDraft && !headerHasNextStep"
              :to="documentPath('editar')"
              :icon="reviewing ? 'i-lucide-badge-check' : 'i-lucide-pencil'"
              :label="
                reviewing
                  ? t('workspace.reviewAndValidate')
                  : t('workspace.editDraft')
              "
            />
            <!-- The account's private notes on the document, marked on
                 the original text while it is on show. -->
            <DocumentNotes
              v-if="!composing"
              ref="notes"
              :notes-url="notesUrl"
              :blocks="base"
              :root="notesRoot"
              :selection-excerpt="touchSelectionExcerpt"
              @locate="showNoteBlock"
              @note-selection="textActions?.noteSelection()"
            />
            <!-- The uploaded PDF in a tab of its own, to zoom, print or save
                 it, on every screen: the pages below leave the button out
                 (`open-button` false). -->
            <UButton
              v-if="document.format === 'file' && document.fileUrl"
              :to="document.fileUrl"
              external
              target="_blank"
              color="neutral"
              variant="outline"
              icon="i-lucide-external-link"
              :label="t('workspace.text.openPdfTab')"
              data-testid="document-open-pdf"
            />
            <!-- The signed PDF, once published: it leads. -->
            <UButton
              v-if="document.signedFile"
              :to="document.signedFile.url"
              external
              target="_blank"
              color="neutral"
              variant="outline"
              icon="i-lucide-file-signature"
              :label="
                document.kind === 'minutes'
                  ? t('workspace.text.openSignedRecord')
                  : t('workspace.text.openSignedDocument')
              "
              :aria-label="`${
                document.kind === 'minutes'
                  ? t('workspace.text.openSignedRecord')
                  : t('workspace.text.openSignedDocument')
              } ${t('document.file.opensNewTab')}`"
            />
            <span v-if="document.signedFile" class="text-muted text-xs">
              {{
                t(
                  document.kind === "minutes"
                    ? "workspace.text.signedRecordAt"
                    : "workspace.text.signedDocumentAt",
                  {
                    date: formatDate(document.signedFile.signedAt, { locale }),
                  },
                )
              }}
            </span>
            <!-- Asked for from "Más"; it shows only once the PDF is on its
                 way, and then offers the download. -->
            <ExportButton
              v-if="canExportClean"
              ref="cleanExport"
              :assembly="assembly.id"
              :document="document.id"
              variant="clean"
              button-variant="outline"
              hide-idle
            />
            <ExportButton
              v-if="canDownloadWithAmendments"
              ref="annotatedExport"
              :assembly="assembly.id"
              :document="document.id"
              variant="annotated"
              button-variant="outline"
              hide-idle
            />
            <ExportPackageDialog
              v-if="canDownloadWithAmendments"
              v-model:open="packageOpen"
              :api-base="packageApiBase"
              :preset="packagePreset"
            />
            <!-- The rest, out of the first plane: one entry shows as
                 itself, several fold into "Más". -->
            <UButton
              v-if="moreEntries.length === 1 && moreEntries[0]"
              color="neutral"
              variant="outline"
              data-more-entry
              v-bind="moreButton(moreEntries[0])"
            />
            <UDropdownMenu
              v-else-if="moreEntries.length > 1"
              :items="moreItems"
              :content="{ align: 'end' }"
              :ui="{
                content: 'w-80 max-w-[calc(100vw-2rem)]',
                item: 'items-start',
                itemLabel: 'whitespace-normal',
                itemDescription: 'whitespace-normal text-muted',
              }"
            >
              <UButton
                icon="i-lucide-ellipsis"
                trailing-icon="i-lucide-chevron-down"
                color="neutral"
                variant="outline"
                data-more-entry
                :label="t('workspace.more.label')"
              />
            </UDropdownMenu>
          </div>
        </div>
      </DocumentHeader>

      <!-- A signed document nothing votes (a report), once published: its
           main presenter signs it here (user's decisions of 2026-11-28).
           A voted one is signed from its «Consolidado». -->
      <DocumentSigning
        v-if="document.signing && !document.voted && !composer"
        :document="document"
        :document-api="documentApi"
        @changed="refreshDocument()"
      />

      <CommonCollapse
        v-if="document.summary && !composer"
        :open="!folded"
        :class="{ '-mt-4': folded }"
      >
        <p class="text-muted max-w-3xl text-sm whitespace-pre-line">
          {{ document.summary }}
        </p>
      </CommonCollapse>

      <!-- Uploaded PDF -->
      <DocumentPdfViewer
        v-if="document.format === 'file'"
        :url="document.fileUrl"
        :title="document.title"
        :description="
          kindAcceptsFile(document.kind)
            ? undefined
            : t('workspace.text.fileDescription')
        "
        :pending-description="t('workspace.text.filePending')"
        :open-button="false"
      />
      <!-- After the PDF's last page: scrolling through it marks it read
           (useAutoReadMark). -->
      <div
        v-if="document.format === 'file'"
        :key="document.id"
        ref="textEnd"
        aria-hidden="true"
        class="h-px"
      />
      <!-- Past its last page, the way on without going back up: the reading
           bar's arrows again, in one row (no header folds over a PDF). -->
      <DocumentReadBar
        v-if="document.format === 'file'"
        :document="document"
        compact
        trail
        :label="t('readMarks.bar.endLabel')"
        class="border-default justify-items-center border-t pt-3"
      />
      <template v-else-if="!isPublished">
        <!-- Not published yet. Its notice not while it is back with its
             presenters: the header says so. -->
        <UAlert
          v-if="document.amendable && !document.correctionRequestedAt"
          color="info"
          variant="subtle"
          icon="i-lucide-info"
          :title="t('workspace.text.unpublished')"
          :description="t('workspace.text.unpublishedDescription')"
        />
        <!-- A box of 52rem, centred; the text in it keeps the editor's
             measure (`reading-measure`, main.css); with an index the left
             padding leaves its marks room apart. -->
        <div
          v-if="fallbackText && fallbackText.length > 0"
          class="reading-measure border-default rounded-lg border p-4 sm:p-6 lg:px-[max(2.75rem,calc((100%_-_52rem)/2))]"
          :class="{ 'sm:ps-11': draftOutline.length > 1 }"
        >
          <template v-if="draftOutline.length > 1">
            <!-- Marks in the box's left margin, kept in view as the draft
                 scrolls; they take no room of their own. -->
            <div class="sticky top-4 z-20 -ms-9 h-0 max-sm:hidden">
              <ContentOutlineRail
                :items="draftOutline"
                :current="() => draftView?.currentHeading() ?? null"
                @select="
                  (id) => draftView?.scrollToBlock(id, { align: 'start' })
                "
              />
            </div>
            <!-- No margin for them on a narrow screen: a floating button. -->
            <div class="sticky top-3 z-10 mb-3 w-fit sm:hidden">
              <ContentOutline
                :items="draftOutline"
                :current="() => draftView?.currentHeading() ?? null"
                @select="
                  (id) => draftView?.scrollToBlock(id, { align: 'start' })
                "
              />
            </div>
          </template>
          <ContentView ref="draftView" :blocks="fallbackText" />
        </div>
        <CommonEmptyState
          v-else
          icon="i-lucide-file-clock"
          :title="t('workspace.text.empty')"
          variant="outline"
        />
      </template>
      <template v-else>
        <!-- Workspace. First, the Secretaría sent some of the actor's
             amendments back. -->
        <UAlert
          v-if="corrections.length > 0 && canAmend && !composing"
          color="warning"
          variant="subtle"
          icon="i-lucide-message-square-warning"
          :title="
            t(
              'workspace.corrections.title',
              { count: corrections.length },
              corrections.length,
            )
          "
          :description="
            t('workspace.corrections.description', corrections.length)
          "
          :actions="[
            {
              label: t('workspace.corrections.action'),
              icon: 'i-lucide-pencil-line',
              color: 'neutral',
              variant: 'outline',
              onClick: openCorrections,
            },
          ]"
        />

        <!-- The amendment composer, in place of the text and the list -->
        <LazyAmendmentComposer
          v-if="composer"
          :key="composer.key"
          :base="base"
          :document="document"
          :amendments-url="amendmentsUrl"
          :mode="composer.mode"
          :start-block-id="composer.startBlockId"
          :start-selection="composer.startSelection"
          :draft="composerDraft"
          :draft-authors="composer.draftAuthors"
          :others="list.listed.value"
          :label-of="list.labelOf"
          @close="closeComposer"
          @saved="onComposerSaved"
          @submitted="onComposerSubmitted"
          @conflict="refreshAll()"
          @reload="reloadComposer"
        />

        <UTabs
          v-show="!composer"
          v-model="mobilePane"
          :items="paneItems"
          :content="false"
          size="sm"
          class="lg:hidden"
          :ui="{ trailingBadgeSize: 'md' }"
          :aria-label="t('workspace.panes.label')"
        />

        <!-- The index on narrow screens, floating at the corner while the text
             scrolls with the page. On a phone it rises above the «En
             sesión» pill, which takes the whole width there (M-045); the
             end of the text leaves it room (`textPanelUi`). -->
        <div
          v-if="textOutline.length > 1 && mobilePane === 'text' && !composer"
          class="fixed start-4 bottom-4 z-30 max-sm:bottom-[calc(1rem+var(--shell-session-pill-room,0px))] lg:hidden"
        >
          <ContentOutline
            :items="textOutline"
            :current="() => textView?.currentHeading() ?? null"
            @select="(id) => textView?.scrollToBlock(id, { align: 'start' })"
          />
        </div>

        <!-- On large screens it takes the height the header above leaves in
             the hub body (flex-1; it clips, so its text never stretches it):
             the text and the list scroll inside it and the page does not, so
             there is never a second scroll bar nor room below the text.
             Under 20rem of room (a laptop of 768 px leaves some 25rem) the
             page scrolls instead. -->
        <!-- Hidden, not removed, while the amendment composer is open: the
             text keeps its place for when it closes. -->
        <div
          v-show="!composer"
          ref="workspaceBox"
          class="border-default flex flex-col overflow-hidden rounded-lg border max-sm:rounded-none max-sm:border-x-0 lg:min-h-80 lg:flex-1 lg:flex-row"
        >
          <!-- Text -->
          <UDashboardPanel
            id="document-workspace-text"
            :resizable="!textOnly"
            :default-size="58"
            :min-size="35"
            :max-size="72"
            :class="textPanelClass"
            :ui="textPanelUi"
          >
            <template #header>
              <!-- Below lg the tabs take the room the rest leaves and scroll
                   in it (their list is `overflow-x-auto`), never the
                   toolbar; from lg the rest wraps under them instead. -->
              <UDashboardToolbar
                :ui="{
                  root: 'flex-wrap max-lg:flex-nowrap gap-2 py-2 min-h-12 h-auto',
                  left: 'min-w-0 max-w-full flex-wrap max-lg:flex-1',
                  right: 'flex-wrap',
                }"
              >
                <template #left>
                  <!-- The acta in force has only itself: nothing amends it. -->
                  <span
                    v-if="recordInForce"
                    class="text-highlighted text-sm font-medium"
                  >
                    {{ t("workspace.modes.inForce") }}
                  </span>
                  <UTabs
                    v-else
                    ref="modeTabs"
                    v-model="textMode"
                    :items="modeItems"
                    :content="false"
                    color="neutral"
                    size="xs"
                    class="max-w-full"
                    :ui="{
                      list: `w-auto max-w-full overflow-x-auto ${modeTabsFade}`,
                      trigger: 'shrink-0 grow-0 max-sm:min-h-8',
                    }"
                    :aria-label="t('workspace.modes.label')"
                    @update:model-value="onTextMode"
                  />
                </template>
                <template
                  v-if="
                    showAcceptedSwitch ||
                    showAmendmentsToggle ||
                    showMarkersSwitch ||
                    textMode === 'compare' ||
                    textPage !== null
                  "
                  #right
                >
                  <!-- The PDF page being read (its «pág. N» marks sit
                       beside the text). -->
                  <ContentPageIndicator
                    :page="textPage"
                    :total="textPageTotal"
                    compact
                  />
                  <!-- How the text shows, behind one button, so the tabs and
                       these fit on one line beside the list. -->
                  <UPopover
                    v-if="
                      showMarkersSwitch ||
                      showAcceptedSwitch ||
                      textMode === 'compare'
                    "
                    :content="{ align: 'end' }"
                  >
                    <!-- Only its icons on a phone, so the tabs keep the
                         room; its name stays for screen readers. -->
                    <UButton
                      color="neutral"
                      variant="ghost"
                      size="sm"
                      icon="i-lucide-sliders-horizontal"
                      trailing-icon="i-lucide-chevron-down"
                      data-testid="view-options"
                    >
                      <span class="max-sm:sr-only">{{
                        t("workspace.viewOptions")
                      }}</span>
                    </UButton>
                    <template #content>
                      <div class="flex max-w-80 flex-col gap-3 p-3">
                        <USwitch
                          v-if="showMarkersSwitch"
                          v-model="marginMarkers"
                          size="sm"
                          :label="t('workspace.marginMarkers')"
                          data-testid="margin-markers"
                        />
                        <USwitch
                          v-if="textMode === 'compare'"
                          v-model="compareDiffShown"
                          size="sm"
                          :label="t('workspace.compare.diff')"
                          data-testid="compare-diff"
                        />
                        <USwitch
                          v-if="showAcceptedSwitch"
                          v-model="includeAccepted"
                          size="sm"
                          :label="t('workspace.includeAccepted')"
                        />
                      </div>
                    </template>
                  </UPopover>
                  <!-- Beside the list, only its icon (the tooltip and the
                       label for screen readers name it); with the list
                       hidden there is room for the words and the count. -->
                  <UTooltip
                    v-if="showAmendmentsToggle"
                    :text="listHidden ? undefined : t('workspace.panes.hide')"
                    :disabled="listHidden"
                  >
                    <UButton
                      color="neutral"
                      variant="ghost"
                      size="sm"
                      :icon="
                        listHidden
                          ? 'i-lucide-panel-right-open'
                          : 'i-lucide-panel-right-close'
                      "
                      :label="
                        listHidden ? t('workspace.panes.show') : undefined
                      "
                      :aria-label="
                        listHidden ? undefined : t('workspace.panes.hide')
                      "
                      :aria-expanded="!listHidden"
                      aria-controls="dashboard-panel-document-workspace-amendments"
                      data-testid="amendments-toggle"
                      @click="toggleAmendments"
                    >
                      <template v-if="listHidden" #trailing>
                        <UBadge
                          :label="String(list.listed.value.length)"
                          color="neutral"
                          variant="subtle"
                          size="md"
                        />
                      </template>
                    </UButton>
                  </UTooltip>
                </template>
              </UDashboardToolbar>
            </template>

            <template #body>
              <!-- The index as marks in the panel's left margin, kept in
                   view as the text scrolls; no room of their own (the body
                   is a column with gaps). Narrow screens float a button
                   instead (above). -->
              <div
                v-if="textOutline.length > 1"
                class="sticky top-2 z-20 -mb-4 h-0 max-lg:hidden"
                :class="outlineRailClass"
              >
                <ContentOutlineRail
                  :items="textOutline"
                  :current="() => textView?.currentHeading() ?? null"
                  @select="
                    (id) => textView?.scrollToBlock(id, { align: 'start' })
                  "
                />
              </div>

              <!-- Original -->
              <template v-if="textMode === 'original'">
                <!-- A right click on the text offers to amend there -->
                <AmendmentTextActions
                  ref="textActions"
                  :amend="canAmend && isStructured && !composing"
                  :note="Boolean(notes?.available)"
                  :accept="isBaseBlock"
                  @amend="startAmendmentAt"
                  @note="(blockId, span) => notes?.annotate(blockId, span)"
                >
                  <ContentView
                    ref="textView"
                    :blocks="recordInForce ?? base"
                    :markers="marginMarkers ? list.markers.value : undefined"
                    :marker-name="blockReference"
                    :selected="originalSelected"
                    :pages="textPages"
                    marker-buttons
                    @marker-click="onMarkerClick"
                  />
                </AmendmentTextActions>
              </template>
              <template v-else-if="textMode === 'amended'">
                <!-- One amendment over the full text -->
                <CommonEmptyState
                  v-if="!selectedAmendment"
                  icon="i-lucide-mouse-pointer-click"
                  :title="t('workspace.amended.empty')"
                  :description="
                    isDesktop
                      ? t('workspace.amended.emptyDescription')
                      : t('workspace.amended.emptyDescriptionTab', {
                          tab: t('workspace.panes.amendments'),
                        })
                  "
                  size="sm"
                />
                <template v-else>
                  <div class="flex flex-col gap-2">
                    <p class="text-sm">
                      {{
                        t("workspace.amended.showing", {
                          label: list.labelOf(selectedAmendment.id),
                        })
                      }}
                    </p>
                    <div
                      v-if="selectedOverlaps.length > 0"
                      class="flex flex-wrap items-center gap-1.5"
                    >
                      <span class="text-warning text-sm">
                        <UIcon
                          name="i-lucide-layers"
                          class="me-1 size-4 align-middle"
                          aria-hidden="true"
                        />
                        {{ t("workspace.amended.overlaps") }}
                      </span>
                      <UButton
                        v-for="overlap in selectedOverlaps"
                        :key="overlap.id"
                        size="xs"
                        color="warning"
                        variant="soft"
                        :label="list.labelOf(overlap.id)"
                        @click="selectAmendment(overlap.id)"
                      />
                    </div>
                  </div>
                  <UAlert
                    v-if="!amendedAnnotated"
                    color="warning"
                    variant="subtle"
                    icon="i-lucide-triangle-alert"
                    :title="t('workspace.amended.invalid')"
                  />
                  <ContentView
                    v-if="amendedAnnotated"
                    ref="textView"
                    :annotated="amendedAnnotated"
                    mode="diff"
                    :selected="overlapBlockIds"
                    :pages="basePages"
                    :gutter="textGutter"
                  />
                </template>
              </template>
              <template
                v-else-if="textMode === 'consolidated' && consolidation"
              >
                <!-- Live consolidation -->
                <UAlert
                  v-if="finalText && conciliation.length > 0"
                  color="warning"
                  variant="subtle"
                  icon="i-lucide-git-merge"
                  :title="t('document.pendingConciliation.status')"
                  :description="
                    conciliation
                      .map((passage) =>
                        t('document.pendingConciliation.passage', {
                          codes: joinedPendingCodes(
                            passage.amendmentIds,
                            list.labelOf,
                          ),
                        }),
                      )
                      .join(' · ')
                  "
                />
                <UAlert
                  v-else-if="finalText && unapplied.length === 0"
                  color="success"
                  variant="subtle"
                  icon="i-lucide-badge-check"
                  :title="t('workspace.consolidated.final')"
                />
                <UAlert
                  v-else-if="!finalText && consolidation.applied.length === 0"
                  color="neutral"
                  variant="subtle"
                  icon="i-lucide-info"
                  :title="t('workspace.consolidated.none')"
                />
                <p
                  v-else-if="consolidation.applied.length > 0"
                  class="text-muted text-sm"
                >
                  {{
                    t(
                      "workspace.consolidated.applied",
                      { count: consolidation.applied.length },
                      consolidation.applied.length,
                    )
                  }}
                </p>
                <UAlert
                  v-if="!finalText && pendingPassages.length > 0"
                  color="info"
                  variant="subtle"
                  icon="i-lucide-pen-line"
                  :title="
                    t(
                      'workspace.consolidated.pendingWordings',
                      { count: pendingPassages.length },
                      pendingPassages.length,
                    )
                  "
                  :description="
                    pendingPassages
                      .map((passage) =>
                        passage.amendmentIds
                          .map((id) => list.labelOf(id))
                          .join(', '),
                      )
                      .join(' · ')
                  "
                />
                <UAlert
                  v-if="shownConflicts.length > 0"
                  color="warning"
                  variant="subtle"
                  icon="i-lucide-triangle-alert"
                  :title="
                    finalText
                      ? t(
                          'document.unapplied.title',
                          { count: unapplied.length },
                          unapplied.length,
                        )
                      : t('workspace.consolidated.conflicts')
                  "
                >
                  <template #description>
                    <ul class="list-disc ps-5">
                      <li
                        v-for="conflict in shownConflicts"
                        :key="conflict.amendmentId"
                      >
                        {{
                          conflict.conflictsWith.length > 0
                            ? t("workspace.consolidated.conflictWith", {
                                label: list.labelOf(conflict.amendmentId),
                                others: conflict.conflictsWith
                                  .map((id) => list.labelOf(id))
                                  .join(", "),
                              })
                            : t("workspace.consolidated.conflictInvalid", {
                                label: list.labelOf(conflict.amendmentId),
                              })
                        }}
                      </li>
                    </ul>
                  </template>
                </UAlert>
                <template v-if="correctedFinal">
                  <UAlert
                    color="neutral"
                    variant="subtle"
                    icon="i-lucide-spell-check"
                    :title="t('workspace.consolidated.corrected')"
                    :actions="[
                      {
                        label: t('workspace.consolidated.seeCorrections'),
                        color: 'neutral',
                        variant: 'outline',
                        to: documentPath('consolidado'),
                      },
                    ]"
                  />
                  <ContentView
                    ref="textView"
                    :blocks="correctedFinal"
                    :pending="pendingMarks"
                    :pages="textPages"
                    :gutter="textGutter"
                  />
                </template>
                <ContentView
                  v-else
                  ref="textView"
                  :annotated="shownAnnotated"
                  mode="provenance"
                  :label="list.shortLabelOf"
                  :focus="selectedId"
                  :pending="finalText ? pendingMarks : []"
                  :pages="textPages"
                  :gutter="textGutter"
                  interactive
                  @amendment-click="selectAmendment($event, { fromText: true })"
                />
              </template>
              <template v-else-if="textMode === 'compare' && compareDiffShown">
                <!-- One text, the changes marked on it -->
                <p class="text-muted text-sm">
                  {{
                    finalText
                      ? t("workspace.compare.diffFinal")
                      : t("workspace.compare.diffConsolidated")
                  }}
                </p>
                <ContentView
                  ref="textView"
                  :annotated="shownAnnotated"
                  mode="diff"
                  :pages="basePages"
                  :gutter="textGutter"
                />
              </template>
              <div v-else-if="textMode === 'compare'" class="@container">
                <!-- Side by side -->
                <div class="grid gap-6 @3xl:grid-cols-2">
                  <section class="min-w-0">
                    <h3
                      class="text-muted mb-3 text-xs font-semibold tracking-wide uppercase"
                    >
                      {{ t("workspace.compare.original") }}
                    </h3>
                    <ContentView
                      :blocks="base"
                      :pages="basePages"
                      @page="sidePage = $event"
                    />
                  </section>
                  <section
                    class="border-default min-w-0 border-t pt-6 @3xl:border-t-0 @3xl:border-s @3xl:ps-6 @3xl:pt-0"
                  >
                    <h3
                      class="text-muted mb-3 text-xs font-semibold tracking-wide uppercase"
                    >
                      {{
                        finalText
                          ? t("workspace.compare.final")
                          : t("workspace.compare.consolidated")
                      }}
                    </h3>
                    <ContentView :blocks="compareBlocks" />
                  </section>
                </div>
              </div>
              <!-- Reaching it marks the document read (useAutoReadMark). -->
              <div
                v-if="textMode !== 'amended' || selectedAmendment"
                :key="document.id"
                ref="textEnd"
                aria-hidden="true"
                class="h-px"
              />
              <!-- Past the end, the way on without going back up: the reading
                   bar's arrows again, in one row. Below lg only: from lg the
                   folded header already holds them over the text. -->
              <DocumentReadBar
                v-if="
                  !composing && (textMode !== 'amended' || selectedAmendment)
                "
                :document="document"
                compact
                trail
                :label="t('readMarks.bar.endLabel')"
                class="border-default mt-6 justify-items-center border-t pt-3 lg:hidden"
              />
            </template>
          </UDashboardPanel>

          <!-- Amendments -->
          <UDashboardPanel
            id="document-workspace-amendments"
            :class="amendmentsPanelClass"
            :ui="panelUi"
          >
            <template v-if="!composing && !showDesktopDetail" #header>
              <div
                class="border-default flex flex-col gap-2 border-b px-4 py-2.5 sm:px-5"
              >
                <h2 ref="listHeading" tabindex="-1" class="sr-only">
                  {{ t("workspace.panes.amendments") }}
                </h2>
                <AmendmentFilterBar
                  v-model="list.filters.value"
                  v-model:tab="listTab"
                  :author-options="list.authorOptions.value"
                  :can-filter-mine="Boolean(member)"
                  :show-review-filter="showReviewFilter"
                  :show-returned-filter="list.returned.value.length > 0"
                  :block-label="filteredBlockLabel"
                  :show-mine="showMineTab"
                  :mine-waiting="mineWaiting"
                  :mine-urgent="corrections.length > 0"
                  :total="list.listed.value.length"
                  :kind-totals="kindTotals"
                  :unread="list.unreadIds.value.length"
                  :withdrawn="withdrawnTotal"
                />
              </div>
            </template>

            <template #body>
              <!-- The transactional composer; else the open amendment's
                   detail (wide screens); else my amendments or all. -->
              <LazyTransactionalComposer
                v-if="transactional"
                :key="transactional.key"
                :base="base"
                :document="document"
                :amendments-url="amendmentsUrl"
                :amendments="list.listed.value"
                :label-of="list.labelOf"
                :transact-any="transactAny"
                :initial-source-ids="transactional.sourceIds"
                :revise="
                  transactional.reviseId
                    ? (list.listed.value.find(
                        (item) => item.id === transactional!.reviseId,
                      ) ?? null)
                    : null
                "
                @close="onTransactionalClose"
                @created="onTransactionalCreated"
                @view="onTransactionalView"
                @conflict="refreshAll()"
                @passage="transactionalPassage = $event"
              />
              <AmendmentDetail
                v-else-if="showDesktopDetail && selectedAmendment"
                ref="desktopDetail"
                :amendment="selectedAmendment"
                :base="base"
                :document="document"
                :amendments-url="amendmentsUrl"
                :label-of="list.labelOf"
                :relations="list.relationsOf(selectedAmendment.id)"
                :candidates="relationCandidates"
                :overlaps="selectedOverlaps"
                :decisions-url="decisionsUrl"
                :can-transact="canTransact"
                :transact-any="transactAny"
                :nav="detailNav"
                @close="closeDetail"
                @select="selectAmendment"
                @locate="showInDocument"
                @edit="onDetailEdit"
                @transact="onDetailTransact"
                @include="onDetailInclude"
                @updated="list.upsert"
                @replaced="list.replace"
                @removed="onDetailRemoved"
                @changed="refreshAll()"
              />
              <template v-else-if="listTab === 'mine' && showMineTab">
                <!-- My amendments: drafts, corrections and where the rest
                     stand -->
                <CommonEmptyState
                  v-if="list.mine.value.length === 0"
                  icon="i-lucide-file-pen"
                  :title="t('workspace.mine.empty')"
                  :description="
                    canAmend ? t('workspace.mine.emptyDescription') : undefined
                  "
                  size="sm"
                />
                <ul
                  v-else
                  class="flex flex-col gap-2"
                  :aria-label="t('workspace.tabs.mine')"
                >
                  <li v-for="item in list.mine.value" :key="item.id">
                    <AmendmentCard
                      :amendment="item"
                      :label="list.labelOf(item.id)"
                      :label-of="list.labelOf"
                      :selected="selectedId === item.id"
                      :status-of="amendmentStatusOf"
                      mine
                      :where="mineWhere(item)"
                      @select="selectAmendment"
                    />
                  </li>
                </ul>
              </template>
              <template v-else>
                <!-- All amendments. First, for the Secretaría, what it still
                     has to check or publish, and what it sent back for
                     correction. -->
                <div
                  v-if="reviewQueueItems.length > 0"
                  class="flex flex-wrap items-center gap-x-2 gap-y-1.5"
                  role="group"
                  :aria-label="t('amendment.review.label')"
                >
                  <span class="text-muted text-sm" aria-hidden="true">
                    {{ t("amendment.review.label") }}:
                  </span>
                  <UButton
                    v-for="item in reviewQueueItems"
                    :key="item.filter"
                    size="xs"
                    color="neutral"
                    :variant="
                      list.filters.value.review === item.filter
                        ? 'subtle'
                        : 'ghost'
                    "
                    :icon="item.icon"
                    :label="item.label"
                    :aria-pressed="list.filters.value.review === item.filter"
                    @click="toggleReviewFilter(item.filter)"
                  />
                </div>

                <p class="sr-only" aria-live="polite">{{ listAnnouncement }}</p>

                <div
                  v-if="
                    list.pending.value && list.amendments.value.length === 0
                  "
                  class="flex flex-col gap-3"
                  role="status"
                >
                  <span class="sr-only">{{ t("amendment.list.loading") }}</span>
                  <USkeleton
                    v-for="i in 4"
                    :key="i"
                    aria-hidden="true"
                    class="h-24 w-full"
                  />
                </div>

                <UAlert
                  v-else-if="
                    list.error.value && list.amendments.value.length === 0
                  "
                  color="error"
                  variant="subtle"
                  icon="i-lucide-circle-alert"
                  role="alert"
                  :title="t('amendment.list.error')"
                  :actions="[
                    {
                      label: t('amendment.actions.retry'),
                      icon: 'i-lucide-refresh-ccw',
                      color: 'neutral',
                      variant: 'outline',
                      onClick: () => {
                        void list.refresh();
                      },
                    },
                  ]"
                />

                <CommonEmptyState
                  v-else-if="list.source.value.length === 0"
                  icon="i-lucide-message-square-dashed"
                  :title="t('amendment.list.empty')"
                  :description="
                    canAmend
                      ? t('amendment.list.emptyCanAmend')
                      : t('amendment.list.emptyDescription')
                  "
                  size="sm"
                />

                <CommonEmptyState
                  v-else-if="list.filtered.value.length === 0"
                  icon="i-lucide-filter-x"
                  :title="t('amendment.list.emptyFiltered')"
                  size="sm"
                >
                  <template #action>
                    <UButton
                      color="neutral"
                      variant="outline"
                      icon="i-lucide-filter-x"
                      :label="t('amendment.filters.clear')"
                      @click="list.resetFilters()"
                    />
                  </template>
                </CommonEmptyState>

                <AmendmentList
                  v-else
                  :groups="list.groups.value"
                  :selected-id="selectedId"
                  :label-of="list.labelOf"
                  :can-transact="canTransact"
                  :transact-any="transactAny"
                  :status-of="amendmentStatusOf"
                  by-answer
                  @select="selectAmendment"
                  @transact="startTransactional"
                />
              </template>
            </template>
          </UDashboardPanel>
        </div>

        <!-- Detail (narrow screens) -->
        <USlideover
          v-model:open="mobileDetailOpen"
          side="right"
          :title="selectedAmendment ? list.labelOf(selectedAmendment.id) : ''"
          :description="t('workspace.detailDescription')"
          :ui="{ content: 'max-w-full sm:max-w-lg', body: 'p-4 sm:p-6' }"
          :content="mobileDetailContent"
          @after:leave="onSlideoverClosed"
        >
          <template #body>
            <AmendmentDetail
              v-if="selectedAmendment"
              ref="mobileDetail"
              in-overlay
              :amendment="selectedAmendment"
              :base="base"
              :document="document"
              :amendments-url="amendmentsUrl"
              :label-of="list.labelOf"
              :relations="list.relationsOf(selectedAmendment.id)"
              :candidates="relationCandidates"
              :overlaps="selectedOverlaps"
              :decisions-url="decisionsUrl"
              :can-transact="canTransact"
              :transact-any="transactAny"
              :nav="detailNav"
              @close="closeDetail"
              @select="selectAmendment"
              @locate="showInDocument"
              @edit="onDetailEdit"
              @transact="onDetailTransact"
              @include="onDetailInclude"
              @updated="list.upsert"
              @replaced="list.replace"
              @removed="onDetailRemoved"
              @changed="refreshAll()"
            />
          </template>
        </USlideover>
      </template>
    </template>
  </div>
</template>
