<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import { isPastDeadline } from "~~/shared/utils/calendar";
import { provideAmendmentLinks } from "~/composables/amendment/amendmentLinks";
import type {
  AmendmentDto,
  DocumentAmendmentsDto,
  DocumentDto,
} from "~~/shared/types/api";
import type { Block } from "~~/shared/types/content";
import { useBlockLabels } from "~/composables/document/useBlockLabels";
import { canChangeAmendmentAuthors } from "~~/shared/utils/amendmentAuthors";
import { canReclassifyAmendment } from "~~/shared/utils/amendmentReclassify";
import { firstTouchedBlockId } from "~~/shared/utils/content/ops";
import { isSessionReplacing } from "~/composables/session/sessionModel";
import { AMENDMENT_CHANGE_SELECTOR } from "~/utils/amendmentChange";
import { scrollParentOf } from "~/utils/scrollAnchor";
import { CONTENT_LANG } from "~/components/content/-contentLang";
import {
  transactionalAuthorTurn,
  transactionalClosure,
  isLateAwaitingAdmission,
  transactionalGroupSources,
  transactionalLinksOf,
  transactionalProgressMessage,
  transactionalProgressOf,
  transactionalRejectedBy,
  transactionalRejectedByAuthors,
  transactionalSourceEligible,
  transactionalStandIn,
  transactionalsOverSource,
  presentsOriginal,
} from "~/composables/amendment/transactional";
import { useTransactionalProgressText } from "~/composables/amendment/useTransactionalProgressText";
import {
  amendmentAuthorsInOrder,
  amendmentErrorKey,
  amendmentErrorReasons,
  amendmentHistoryVersion,
  amendmentLateOnSend,
  amendmentLateState,
  amendmentReviewView,
  amendmentSentNotice,
  amendmentStatusLine,
  showAmendmentAdmission,
  withdrawnOnBehalfOf,
  type AmendmentNeighbours,
  type AmendmentOverlap,
  type AmendmentRelationView,
} from "~/composables/amendment/workspace";
import {
  incorporatedClashIds,
  isIncorporated,
} from "~/components/proponent-review/-review";

/**
 * One amendment, read on its own. What matters comes first, in this order:
 * 1. its code, who presents it and ONE status (where it stands with the
 *    Secretaría while that says more, what a transactional waits for, or
 *    how it ended: the same rule as its card);
 * 2. what changes: only the passage it touches, with a little context.
 *    "Ver en el documento" asks the page to show the change in the full
 *    text (`locate`); the text never changes view by itself;
 * 3. why: its justification;
 * 4. what is the viewer's turn: the Secretaría's review (validate, publish,
 *    ask for a correction, record the assembly's decision on a late one,
 *    and for an author "Corregir y volver a enviar"), moving it between
 *    "de forma" and "de contenido" (those who review amendments, while it
 *    is presented and undecided; with undoing the validation and changing
 *    who presents it, folded under "Ver detalles" once it is validated and
 *    the review waits for nothing, `correctionsInFront`), the main
 *    presenter's answer (or the
 *    Mesa's for it), a transactional over it waiting for the viewer as its
 *    main author, and the parties of a transactional when the viewer is
 *    one of them or the Mesa records their answers. The author's own
 *    actions (edit, send, withdraw, delete a draft) and "Proponer una
 *    transaccional" are buttons in the footer; below sm, "Retirar" and the
 *    transaction actions share one "Más" menu, so it keeps to one row.
 *
 * Everything else is folded under "Ver detalles": authors and dates (late,
 * admission, change typology), outcome and vote, overlaps, transactional
 * links and the answers that are not the viewer's to give, relations and
 * the history. A panel that asks the viewer to act is never folded.
 *
 * Above it all, "Volver a la lista" (not in a slideover, `inOverlay`, whose
 * X does it) and, when the page says where the
 * amendment sits in the list on screen (`nav`), "Anterior · 3 de 17 ·
 * Siguiente", also with the left and right arrows and K / J. The shortcuts
 * are off while typing, inside a dialog, menu, list box or tab list (where
 * the keys mean something else), and while a request runs or a
 * confirmation is open.
 *
 * Transactionals proposed over this amendment are listed with what its main
 * author answered (who, what, when): the main author answers them here,
 * its co-authors read the answer, also after the transactional was decided.
 * Only the first one waiting for the viewer's answer gets the primary
 * button. On a transactional, the main authors of the amendments it would
 * replace answer in its list of parties, and its history names who
 * answered. Once closed, its outcome says why: who rejected it (from its
 * acceptances, as its outcome note is left for the Mesa's own words), or
 * which amendment it groups was settled or replaced meanwhile, when no
 * note says it. A replaced amendment's outcome names the transactional that
 * replaced it. A draft (new, or sent back for correction) has no answer
 * from the main presenter to show. A draft sent back for correction has
 * one way forward, "Corregir y volver a enviar" in the review panel: the
 * composer shows the note and sends it, so the footer offers no direct
 * send.
 */
const props = withDefaults(
  defineProps<{
    amendment: AmendmentDto;
    base: Block[];
    document: DocumentDto;
    /** Base URL of the document's amendments: .../amendments. */
    amendmentsUrl: string;
    labelOf: (id: string) => string;
    relations: AmendmentRelationView[];
    /**
     * The other amendments of the document the viewer sees (to relate it,
     * and to look up the transactionals over it and the ones it combines).
     */
    candidates: AmendmentDto[];
    overlaps?: AmendmentOverlap[];
    /**
     * Where it sits in the list on screen, to move to the one before or
     * after it. None when the list does not hold it.
     */
    nav?: AmendmentNeighbours | null;
    /** GET .../decisions of the assembly, for admission votes in the history. */
    decisionsUrl?: string;
    /** The viewer may propose a transactional on this document. */
    canTransact?: boolean;
    /**
     * It may combine anyone's amendments; otherwise only those whose
     * originals include the viewer's own (transactionalProposers, user's
     * decision of 2026-11-20).
     */
    transactAny?: boolean;
    /**
     * Shown in a slideover whose title is its code and whose X closes it:
     * no "Volver a la lista", and the code's heading only for screen
     * readers (it still labels the article and takes the focus).
     */
    inOverlay?: boolean;
  }>(),
  {
    overlaps: () => [],
    nav: null,
    decisionsUrl: undefined,
    canTransact: false,
    transactAny: true,
    inOverlay: false,
  },
);

const emit = defineEmits<{
  close: [];
  select: [id: string];
  /** "Ver en el documento": show its change in the full text. */
  locate: [amendment: AmendmentDto];
  edit: [amendment: AmendmentDto];
  /** Open the transactional composer on these amendments. */
  transact: [ids: string[]];
  /** Include these amendments in that existing transactional. */
  include: [transactionalId: string, ids: string[]];
  updated: [amendment: AmendmentDto];
  /** The whole list, after the Secretaría validated or published it. */
  replaced: [dto: DocumentAmendmentsDto];
  removed: [id: string];
  /** Something changed elsewhere (relations, a conflict): refetch. */
  changed: [];
}>();

const { t, locale } = useI18n();
const api = useApi();
const toast = useToast();
const headingId = useId();
const detailsId = useId();
const root = useTemplateRef<HTMLElement>("root");
const heading = useTemplateRef<HTMLElement>("heading");
const { member } = useMe();

const url = computed(() => `${props.amendmentsUrl}/${props.amendment.id}`);
const label = computed(() => props.labelOf(props.amendment.id));
/**
 * «CEUM 3, 4 de 17», said once a step with «Anterior» or «Siguiente» lands
 * (ACC-ENM-5).
 */
const stepAnnouncement = ref("");

const busy = ref<"submit" | "withdraw" | "delete" | null>(null);
const detailsOpen = ref(false);
const confirming = ref<"withdraw" | "delete" | null>(null);
const reasons = ref<string[]>([]);

// Confirming «Retirar» or «Eliminar» (ACC-ENM-9): the question names its
// group, its confirm button takes the focus, and cancelling gives the focus
// back to what asked (the button, or «Más» on a phone).
type ConfirmOpener = "withdraw" | "delete" | "more";
let confirmOpener: ConfirmOpener = "withdraw";
const confirmQuestionId = useId();
const confirmButton = useTemplateRef<{ $el?: HTMLElement }>("confirmButton");
const withdrawButton = useTemplateRef<{ $el?: HTMLElement }>("withdrawButton");
const deleteButton = useTemplateRef<{ $el?: HTMLElement }>("deleteButton");
const moreButton = useTemplateRef<{ $el?: HTMLElement }>("moreButton");

function askConfirm(kind: "withdraw" | "delete", from: ConfirmOpener): void {
  confirmOpener = from;
  confirming.value = kind;
}

// A frame later: the «Más» menu gives the focus back to its trigger as it
// closes, and that trigger is gone by then.
watch(
  confirming,
  (kind, previous) => {
    if (!kind || previous || !import.meta.client) return;
    requestAnimationFrame(() => confirmButton.value?.$el?.focus());
  },
  { flush: "post" },
);

async function cancelConfirm(): Promise<void> {
  const from = confirmOpener;
  confirming.value = null;
  await nextTick();
  const opener =
    from === "delete"
      ? deleteButton
      : from === "more"
        ? moreButton
        : withdrawButton;
  (opener.value?.$el ?? heading.value)?.focus();
}

watch(
  () => props.amendment.id,
  () => {
    confirming.value = null;
    reasons.value = [];
    detailsOpen.value = false;
    stepAnnouncement.value = "";
  },
);

// One after another -------------------------------------------------------------

/** "3 de 17", when the list on screen holds this amendment. */
const position = computed(() =>
  props.nav && props.nav.index >= 0
    ? { n: props.nav.index + 1, total: props.nav.total }
    : null,
);

/**
 * Moves to a neighbour. The pressed button stays under the pointer; when it
 * is disabled at the end of the list, focus goes to the heading instead of
 * being lost.
 */
async function go(id: string | null | undefined): Promise<void> {
  if (!id) return;
  stepped = true;
  emit("select", id);
  await nextTick();
  const at = position.value;
  stepAnnouncement.value = at
    ? t("amendment.detail.stepAnnouncement", {
        label: label.value,
        n: at.n,
        total: at.total,
      })
    : "";
  const active = globalThis.document?.activeElement;
  if (
    !active ||
    active === globalThis.document.body ||
    (active instanceof HTMLButtonElement && active.disabled)
  ) {
    heading.value?.focus();
  }
}

// Its change in view ------------------------------------------------------------

const diffBox = useTemplateRef<HTMLElement>("diffBox");
const footer = useTemplateRef<HTMLElement>("footer");
/** The amendment on show came from "Anterior" / "Siguiente". */
let stepped = false;

/**
 * An amendment opened from the list, a mark or a link scrolls just enough
 * for its first change to show above the footer, three lines of it, when a
 * long paragraph of context (or the header) pushes it below the view: the
 * header stays in view whenever the change fits under it. Not when stepping
 * with "Anterior" / "Siguiente", which keep their buttons under the
 * pointer, nor when the code's heading has the focus.
 */
function revealFirstChange(): void {
  const article = root.value;
  const mark = diffBox.value?.querySelector<HTMLElement>(
    AMENDMENT_CHANGE_SELECTOR,
  );
  if (!article || !mark || globalThis.document.activeElement === heading.value)
    return;
  const scroller = scrollParentOf(article);
  const bottom = scroller
    ? scroller.getBoundingClientRect().bottom
    : globalThis.innerHeight;
  const line =
    Number.parseFloat(getComputedStyle(mark).lineHeight) ||
    Number.parseFloat(getComputedStyle(mark).fontSize) * 1.6 ||
    24;
  const limit = bottom - (footer.value?.offsetHeight ?? 0) - line * 3;
  const by = mark.getBoundingClientRect().top - limit;
  if (by <= 0) return;
  const options: ScrollToOptions = {
    top: by,
    behavior: motionScrollBehavior(),
  };
  if (scroller) scroller.scrollBy(options);
  else globalThis.scrollBy(options);
}

onMounted(() => {
  watch(
    () => props.amendment.id,
    () => {
      const skip = stepped;
      stepped = false;
      if (!skip) requestAnimationFrame(revealFirstChange);
    },
    { immediate: true, flush: "post" },
  );
});

/**
 * Shortcuts act once per press, never while a request runs or a
 * confirmation is open, and not inside a dialog, menu, list box, tab list
 * or radio group (where arrows and letters mean something else). The
 * slideover that holds this detail on narrow screens is a dialog too: that
 * one does not block them. Inputs and textareas are skipped by
 * defineShortcuts itself.
 */
function shortcutsBlocked(event?: KeyboardEvent): boolean {
  if (event?.repeat || !props.nav || busy.value || confirming.value) {
    return true;
  }
  const active = import.meta.client ? globalThis.document.activeElement : null;
  const scope = active?.closest(
    '[role="dialog"], [role="menu"], [role="listbox"], [role="tablist"], [role="radiogroup"]',
  );
  if (!scope) return false;
  return !(
    scope.getAttribute("role") === "dialog" &&
    root.value !== null &&
    scope.contains(root.value)
  );
}

function shortcutGo(
  event: KeyboardEvent | undefined,
  direction: "previous" | "next",
): void {
  if (shortcutsBlocked(event)) return;
  void go(props.nav?.[direction]);
}

/**
 * j and k are single-letter shortcuts, which this browser may turn off
 * (WCAG 2.1.4); the arrows are not letters and always work.
 */
const { enabled: letterShortcuts } = useSingleKeyShortcuts();

defineShortcuts({
  arrowleft: (event?: KeyboardEvent) => shortcutGo(event, "previous"),
  arrowright: (event?: KeyboardEvent) => shortcutGo(event, "next"),
  k: (event?: KeyboardEvent) => {
    if (letterShortcuts.value) shortcutGo(event, "previous");
  },
  j: (event?: KeyboardEvent) => {
    if (letterShortcuts.value) shortcutGo(event, "next");
  },
});

// What it is --------------------------------------------------------------------

const decided = computed(
  () =>
    props.amendment.status !== "draft" &&
    props.amendment.status !== "submitted",
);
// The shared clock ticks every minute, so a window that closes while the
// page is open is seen as closed, and hydration matches the server.
const now = useAppNow();
const windowClosed = computed(() => {
  const closesAt = toDate(props.document.window.closesAt);
  // The closing minute is still on time (isPastDeadline).
  return Boolean(closesAt && isPastDeadline(closesAt, now.value));
});
const canManageRelations = computed(
  () =>
    !props.document.finalVote &&
    (props.amendment.can.moderate ||
      props.amendment.can.review ||
      props.document.can.position),
);
/**
 * Not on a draft: it can only be answered once published, and one sent back
 * for correction still carries the row from its first sending.
 */
const showPosition = computed(
  () =>
    props.amendment.status !== "draft" &&
    (props.amendment.position !== null || props.amendment.can.position),
);
const showRelations = computed(
  () =>
    props.amendment.status !== "draft" &&
    (props.relations.length > 0 || canManageRelations.value),
);
const review = computed(() => amendmentReviewView(props.amendment));
/** "Corregir y volver a enviar" already opens the composer, which sends it. */
const fixing = computed(() => review.value?.key === "correction");
/**
 * `can.edit` also says «the viewer's draft» (workspace.ts reads it so), so a
 * closed assembly leaves it on: editing and deleting the draft read the
 * assembly's `can.write` too (useAssemblyWritable), as the server refuses
 * them then.
 */
const writable = useAssemblyWritable();
const canEditDraft = computed(() => props.amendment.can.edit && writable.value);
const showEdit = computed(() => canEditDraft.value && !fixing.value);
const showSubmit = computed(() => props.amendment.can.submit && !fixing.value);
/** Same timing rule as the server: a corrected one keeps its first timing. */
const lateOnSend = computed(() =>
  amendmentLateOnSend(props.amendment, windowClosed.value),
);
/** "Parcial" is the usual kind: only the others are worth a badge. */
const showKind = computed(() => props.amendment.kind !== "partial");

/** This amendment can be combined into a transactional by the viewer. */
const transactable = computed(
  () =>
    props.canTransact &&
    transactionalSourceEligible(props.amendment) &&
    ownsForTransaction(props.amendment),
);
/** Anyone's, or one whose originals include the viewer's own. */
function ownsForTransaction(amendment: AmendmentDto): boolean {
  return (
    props.transactAny ||
    presentsOriginal(amendment, member.value?.id ?? null, byId.value)
  );
}
/**
 * A transactional already replaced it: that one is transacted instead
 * (user's decision of 2026-11-20), when the viewer may and it can be.
 */
const standIn = computed(() => {
  if (!props.canTransact) return null;
  const replacing = transactionalStandIn(props.amendment, byId.value);
  return replacing && ownsForTransaction(replacing) ? replacing : null;
});

/**
 * Whether the viewer may include amendments in this transactional: the
 * server says so (`can.revise`: its main author, the Mesa or the Secretaría,
 * user's decision of 2026-11-19, while it is undecided, the text is open
 * and no inclusion is open), never `canTransact`, which governs proposing
 * a new one.
 */
function revisable(item: AmendmentDto): boolean {
  return item.can.revise;
}
/** «Incluir otra enmienda», on a transactional. */
const includable = computed(() => revisable(props.amendment));
/**
 * The sticky footer, when some action in it applies. Every button in it has
 * its own condition, so one shown for «Incluir otra enmienda» alone (the
 * Mesa or the Secretaría on a transactional still waiting for its parties
 * or its validation) reveals nothing else.
 */
const showFooter = computed(
  () =>
    canEditDraft.value ||
    props.amendment.can.submit ||
    props.amendment.can.withdraw ||
    transactable.value ||
    includable.value,
);
/**
 * The open transactionals this amendment may be included in, for
 * «Incluir en una transaccional».
 */
const includeTargets = computed(() =>
  transactable.value
    ? props.candidates.filter(
        (item) =>
          item.id !== props.amendment.id &&
          revisable(item) &&
          !item.sourceIds.includes(props.amendment.id),
      )
    : [],
);
/**
 * Each one says what it replaces, as far as the viewer sees it («Sustituye a
 * 12 · UGR1, 14 · UM1.», E-161/M-151), so nobody has to remember each «T».
 */
const includeItems = computed(() =>
  includeTargets.value.map((item) => {
    const replaces = item.sourceIds
      .filter((id) => byId.value.has(id))
      .map((id) => props.labelOf(id));
    return {
      label: item.code ?? props.labelOf(item.id),
      description:
        replaces.length > 0
          ? t("transactional.nextSteps.replaces", {
              list: replaces.join(", "),
            })
          : undefined,
      onSelect: () => emit("include", item.id, [props.amendment.id]),
    };
  }),
);
/**
 * «Proponer una transaccional», «Incluir otra enmienda» and the open
 * transactionals to include it in, as menu groups (none when nothing
 * applies).
 */
const transactGroups = computed<DropdownMenuItem[][]>(() => {
  const own: DropdownMenuItem[] = [];
  if (transactable.value) {
    own.push({
      label: t("amendment.detail.transact"),
      icon: "i-lucide-git-merge",
      onSelect: () => emit("transact", [props.amendment.id]),
    });
  }
  if (includable.value) {
    own.push({
      label: t("transactional.revision.includeMore"),
      icon: "i-lucide-git-pull-request-arrow",
      onSelect: () => emit("include", props.amendment.id, []),
    });
  }
  const into = includeItems.value;
  const groups: DropdownMenuItem[][] = own.length > 0 ? [own] : [];
  if (into.length > 0) {
    groups.push([
      { type: "label", label: t("transactional.revision.includeIn") },
      ...into,
    ]);
  }
  return groups;
});
/**
 * The transaction actions as one footer menu when more than one of them
 * applies; null leaves the single one as a button.
 */
const transactMenu = computed<DropdownMenuItem[][] | null>(() => {
  const count = [
    transactable.value,
    includable.value,
    includeItems.value.length > 0,
  ].filter(Boolean).length;
  return count < 2 ? null : transactGroups.value;
});
/** Wide enough for «Retirar» beside the transaction actions in one row. */
const wideFooter = useMediaQuery("(min-width: 640px)");
/**
 * Below sm, «Retirar» and the transaction actions go in one «Más» menu, so
 * the sticky footer keeps to one row (E-161/M-151): «Retirar» last, on its
 * own, still asking first. Null where they fit or «Retirar» is not offered.
 */
const moreMenu = computed<DropdownMenuItem[][] | null>(() => {
  if (wideFooter.value || !props.amendment.can.withdraw) return null;
  const groups = transactGroups.value;
  if (groups.length === 0) return null;
  return [
    ...groups,
    [
      {
        label: t("amendment.actions.withdraw"),
        icon: "i-lucide-undo-2",
        onSelect: () => {
          askConfirm("withdraw", "more");
        },
      },
    ],
  ];
});
/** This one and the amendments on the same passage that can be combined. */
const overlapSources = computed(() => {
  if (!transactable.value) return [];
  const others = new Set(props.overlaps.map((overlap) => overlap.id));
  return transactionalGroupSources([
    props.amendment,
    ...props.candidates.filter((candidate) => others.has(candidate.id)),
  ]);
});

/** Late and validated: the review panel says the assembly has to decide. */
const awaitingDecision = computed(
  () => amendmentLateState(props.amendment) === "awaiting_decision",
);

const blockLabelsOf = useBlockLabels();
/**
 * Where the first change sits, as a heading and «párrafo N» (or «apartado
 * k)», «tabla · fila N») kept apart: the heading wraps to two lines at
 * most, never wider than a phone (ACC-ENM-18), and the paragraph never does, since it is what tells two amendments of one
 * section apart (E-061). `full` is the whole line, for the title.
 */
const where = computed(() => {
  // The first change in the order of the text, as the list sorts it.
  const id = firstTouchedBlockId(props.amendment.ops, props.base);
  if (id === null) return null;
  const first = blockLabelsOf.labelsOf(props.base).get(id);
  if (!first) return null;
  const heading = first.heading || null;
  const paragraph = blockLabelsOf.place(first);
  if (!heading && !paragraph) return null;
  const full = [heading, paragraph].filter(Boolean).join(" · ");
  return { heading, paragraph, full };
});

/** Main author first; marked only when there are several. */
const authors = computed(() => amendmentAuthorsInOrder(props.amendment));

/**
 * The confirmation of «Retirar». Only the main author (or the Mesa)
 * withdraws (UXM-14), and on behalf of every author: it names those the
 * actor does not act for (the main author too when a Mesa co-author
 * withdraws), and says nothing more when there are none.
 */
const withdrawConfirm = computed(() => {
  const question = isSessionReplacing(props.amendment)
    ? t("amendment.detail.withdrawReplacingConfirm")
    : t("amendment.detail.withdrawConfirm");
  const others = withdrawnOnBehalfOf(
    props.amendment,
    member.value?.id ?? null,
  ).map((author) => author.acronym);
  return others.length === 0
    ? question
    : `${question} ${t("amendment.detail.withdrawCoauthors", { names: others.join(", ") })}`;
});

/**
 * The one status at the top: what a presented transactional waits for (as
 * in its card, also once a main author rejected it), else where it stands
 * with the Secretaría while that says more, else its status.
 */
const progress = computed(() =>
  transactionalProgressOf(
    props.amendment,
    member.value?.id ?? null,
    statusOf,
    awaitsAdmissionOf,
  ),
);
const hasProgress = computed(
  () =>
    progress.value !== null &&
    transactionalProgressMessage(progress.value, "long") !== null,
);
const statusLine = computed(() => amendmentStatusLine(props.amendment));

/** Those who review amendments may move it between form and content. */
const canReclassify = computed(
  () =>
    props.amendment.can.review &&
    canReclassifyAmendment(props.amendment, Boolean(props.document.finalVote)),
);
/** Those who review amendments may correct who presents it. */
const canChangeAuthors = computed(
  () =>
    props.amendment.can.review &&
    canChangeAmendmentAuthors(
      props.amendment,
      Boolean(props.document.finalVote),
    ),
);
/**
 * The exceptional corrections (undo the validation, move it between «de
 * forma» and «de contenido», change who presents it) go beside the review
 * while the review still waits for the viewer: validating, publishing or
 * recording the assembly's decision on a late one. Once it is validated and
 * nothing waits, they are nobody's turn and go under «Ver detalles», so the
 * presenter's answer and the notes come first (E-065).
 */
const correctionsInFront = computed(
  () =>
    props.amendment.can.validate ||
    props.amendment.can.publish ||
    awaitingDecision.value,
);
/**
 * The viewer answers it (the main presenter, or the Mesa for it) while it
 * is undecided or its acceptance incorporated it. One the assembly already
 * approved keeps its answer open (user's decision of 2026-11-19), but it is
 * nobody's turn: the panel stays with the details, with a secondary
 * «Cambiar la respuesta».
 */
const positionTurn = computed(
  () =>
    showPosition.value &&
    props.amendment.can.position &&
    (props.amendment.status === "submitted" || isIncorporated(props.amendment)),
);
/** A transactional a main author rejected (closed, the originals carry on). */
const rejectedByAuthors = computed(() =>
  transactionalRejectedByAuthors(props.amendment),
);
const { join } = useTransactionalProgressText();
/** "CEUM y CAUB": who closed it by rejecting it, for its outcome. */
const rejectedBy = computed(() =>
  join(
    transactionalRejectedBy(props.amendment).map((member) => member.acronym),
  ),
);

// Codes of other amendments in this page open them, with a preview
// (AmendmentCodeLinks, user's decision of 2026-11-20).
provideAmendmentLinks({
  get: (id) => byId.value.get(id),
  open: (id) => emit("select", id),
  baseOf: () => props.base,
});

const byId = computed(
  () =>
    new Map(
      [props.amendment, ...props.candidates].map((item) => [item.id, item]),
    ),
);
function statusOf(id: string) {
  return byId.value.get(id)?.status;
}
/** A grouped amendment that is late and awaits the assembly's admission. */
function awaitsAdmissionOf(id: string): boolean {
  const amendment = byId.value.get(id);
  return !!amendment && isLateAwaitingAdmission(amendment);
}
/**
 * What accepting it would set off under the "incorporate" rule, for the
 * answer form: the overlapping amendments already in the text, and the
 * pending transactionals over it, which accepting withdraws.
 */
const acceptClashes = computed(() =>
  incorporatedClashIds(
    props.amendment,
    props.document.acceptedAmendments,
    byId.value.values(),
  ).map((id) => props.labelOf(id)),
);
const acceptWithdraws = computed(() =>
  props.amendment.transactionalIds
    .filter((id) => {
      const item = byId.value.get(id);
      return item?.kind === "transactional" && item.status === "submitted";
    })
    .map((id) => props.labelOf(id)),
);
/** The whole row, so a closure is matched to when its sources were settled. */
function amendmentOf(id: string): AmendmentDto | undefined {
  return byId.value.get(id);
}
/**
 * Closed on its own (an amendment it groups was settled or replaced at that
 * same moment) with no note saying so: its outcome names that amendment.
 */
const closedBecause = computed(() => {
  if (props.amendment.outcomeNote) return null;
  const closure = transactionalClosure(props.amendment, amendmentOf);
  if (!closure?.sourceId) return null;
  return t(`amendment.detail.closedOnItsOwn.${closure.reason}`, {
    source: props.labelOf(closure.sourceId),
  });
});
/** The transactionals that replaced it (it is `transacted`), for its outcome. */
const replacedBy = computed(
  () => transactionalLinksOf(props.amendment, byId.value).replacedBy,
);
/** History labels: only the amendments the viewer sees (else the event's code). */
function historyLabelOf(id: string): string | null {
  return byId.value.has(id) ? props.labelOf(id) : null;
}
/** The amendments a transactional combines, as far as the viewer sees them. */
const sources = computed(() =>
  props.amendment.sourceIds
    .map((id) => byId.value.get(id))
    .filter((item) => item !== undefined),
);
/**
 * Transactionals over this amendment with its main author's answer: open
 * ones, ones a rejection closed, and any it already answered (its
 * co-authors keep seeing who answered, what and when).
 */
const transactionalsOver = computed(() =>
  transactionalsOverSource(props.amendment, byId.value),
);
/** The first one waiting for the viewer's answer: the primary action. */
const firstTurnId = computed(
  () =>
    transactionalsOver.value.find((item) =>
      transactionalAuthorTurn(item, props.amendment, member.value?.id ?? null),
    )?.id ?? null,
);
/** The ones waiting for the viewer's answer as main author: never folded. */
const transactionalsToAnswer = computed(() =>
  transactionalsOver.value.filter((item) =>
    transactionalAuthorTurn(item, props.amendment, member.value?.id ?? null),
  ),
);
/** The rest: answered, closed, or someone else's to answer. */
const transactionalsAnswered = computed(() => {
  const waiting = new Set(transactionalsToAnswer.value.map((item) => item.id));
  return transactionalsOver.value.filter((item) => !waiting.has(item.id));
});
/**
 * A transactional whose parties still answer, seen by one of them or by the
 * Mesa, which records the answers given in the room: its list of parties
 * is the viewer's turn.
 */
const acceptancesTurn = computed(
  () =>
    props.amendment.kind === "transactional" &&
    props.amendment.status === "submitted" &&
    (props.amendment.can.accept ||
      (props.amendment.can.moderate &&
        props.amendment.acceptances.some(
          (party) => party.decision === "pending",
        ))),
);
/** "Incluida en": the other transactionals, not shown with an answer below. */
const transactedInIds = computed(() => {
  const shown = new Set(transactionalsOver.value.map((item) => item.id));
  return props.amendment.transactionalIds.filter((id) => !shown.has(id));
});
/** The document's presenters, main one first. */
const documentPresenters = computed(() => [
  ...(props.document.proponent ? [props.document.proponent] : []),
  ...props.document.coProponents,
]);
/**
 * Who the history may name by id: the parties, the authors and the
 * document's presenters (the Mesa answers for the main one).
 */
const historyMembers = computed(() => [
  ...props.amendment.acceptances.map((party) => party.member),
  ...props.amendment.authors,
  ...documentPresenters.value,
]);

/** Positions, acceptances and relations do not move updatedAt: fold them in. */
const historyVersion = computed(() =>
  amendmentHistoryVersion(
    props.amendment,
    props.relations.map((view) => view.relation.id),
  ),
);

function handleError(error: unknown, fallbackKey: string): void {
  reasons.value = amendmentErrorReasons(error);
  api.notifyError(error, fallbackKey);
  if (api.isConflict(error)) emit("changed");
}

async function submit(): Promise<void> {
  busy.value = "submit";
  reasons.value = [];
  try {
    const updated = await api.send<AmendmentDto>(`${url.value}/submit`);
    const notice = amendmentSentNotice(updated);
    toast.add({
      title:
        notice === "public"
          ? t("amendment.detail.presented")
          : t("amendment.detail.submitted"),
      description: t(
        notice === "public"
          ? "amendment.detail.presentedDescription"
          : notice === "review_late"
            ? "amendment.detail.submittedLate"
            : "amendment.detail.submittedDescription",
      ),
      color: notice === "review_late" ? "warning" : "success",
      icon: "i-lucide-send",
    });
    emit("updated", updated);
  } catch (error) {
    handleError(error, "amendment.detail.submitFailed");
  } finally {
    busy.value = null;
  }
}

async function withdraw(): Promise<void> {
  busy.value = "withdraw";
  try {
    const updated = await api.send<AmendmentDto>(`${url.value}/withdraw`);
    confirming.value = null;
    toast.add({
      title: t("amendment.detail.withdrawn"),
      color: "success",
      icon: "i-lucide-undo-2",
    });
    emit("updated", updated);
    // The question and its buttons are gone: the focus stays in the detail.
    await nextTick();
    heading.value?.focus();
  } catch (error) {
    handleError(error, "amendment.detail.withdrawFailed");
  } finally {
    busy.value = null;
  }
}

/**
 * Sent back to its authors: it is a draft again and leaves the list, so the
 * detail closes (the page gives focus back to the list).
 */
function onCorrected(updated: AmendmentDto): void {
  emit("updated", updated);
  emit("close");
}

/** The review panel has nothing left to show: keep focus in the detail. */
function onReviewSettled(): void {
  heading.value?.focus();
}

// Reading it down to its justification's end marks it read.
const readEnd = useTemplateRef<HTMLElement>("readEnd");
useAutoReadMark("amendment", () => props.amendment.id, readEnd);

defineExpose({
  /** For the page, when it opens this amendment in place of something else. */
  focusHeading: () => heading.value?.focus(),
});

async function remove(): Promise<void> {
  busy.value = "delete";
  try {
    await api.send(url.value, { method: "DELETE" });
    confirming.value = null;
    toast.add({
      title: t("amendment.detail.deleted"),
      color: "success",
      icon: "i-lucide-trash-2",
    });
    emit("removed", props.amendment.id);
  } catch (error) {
    handleError(error, "amendment.detail.deleteFailed");
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <article ref="root" class="flex flex-col gap-5" :aria-labelledby="headingId">
    <!-- Back to the list, and the amendments before and after this one. In
         a slideover its X goes back, and its title names it. -->
    <div
      v-if="!inOverlay || position"
      class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1"
    >
      <UButton
        v-if="!inOverlay"
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
        size="sm"
        class="-ms-2"
        :label="t('amendment.detail.back')"
        @click="emit('close')"
      />
      <nav
        v-if="position"
        class="flex items-center gap-1"
        :aria-label="t('amendment.detail.navLabel')"
      >
        <UButton
          icon="i-lucide-chevron-left"
          color="neutral"
          variant="ghost"
          size="sm"
          :aria-keyshortcuts="letterShortcuts ? 'ArrowLeft K' : 'ArrowLeft'"
          :disabled="!nav?.previous || busy !== null"
          :label="t('common.previous')"
          @click="go(nav?.previous)"
        />
        <span class="text-muted text-sm whitespace-nowrap tabular-nums">
          {{ t("amendment.detail.position", position) }}
        </span>
        <UButton
          trailing-icon="i-lucide-chevron-right"
          color="neutral"
          variant="ghost"
          size="sm"
          :aria-keyshortcuts="letterShortcuts ? 'ArrowRight J' : 'ArrowRight'"
          :disabled="!nav?.next || busy !== null"
          :label="t('common.next')"
          @click="go(nav?.next)"
        />
      </nav>
    </div>
    <!-- Which amendment a step opened; the counter above is not live. -->
    <p class="sr-only" aria-live="polite">{{ stepAnnouncement }}</p>

    <!-- 1. Code, who presents it and one status. -->
    <header class="flex flex-col gap-2">
      <div class="min-w-0">
        <h2
          :id="headingId"
          ref="heading"
          tabindex="-1"
          class="text-highlighted text-lg font-semibold tabular-nums outline-none"
          :class="{ 'sr-only': inOverlay }"
        >
          {{ label }}
        </h2>
        <p
          v-if="where"
          class="text-muted flex min-w-0 items-baseline gap-1 text-sm"
          :title="where.full"
        >
          <span v-if="where.heading" class="line-clamp-2 min-w-0 break-words">{{
            where.heading
          }}</span>
          <span v-if="where.paragraph" class="shrink-0"
            ><template v-if="where.heading">· </template
            >{{ where.paragraph }}</span
          >
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <CommonMemberBadge
          v-if="authors.main"
          :member="authors.main"
          show-name
          wrap
        />
        <span v-if="authors.others.length > 0" class="text-muted text-sm">
          {{
            t(
              "amendment.card.moreAuthors",
              { count: authors.others.length },
              authors.others.length,
            )
          }}
        </span>
        <!-- "Parcial" is the usual kind: only the others are named. -->
        <UBadge
          v-if="showKind"
          color="neutral"
          variant="outline"
          :label="t(`amendment.kinds.${amendment.kind}`)"
        />
        <!-- The account's own mark; nothing for one that is not published. -->
        <ReadToggle :id="amendment.id" kind="amendment" class="ms-auto" />
      </div>
      <TransactionalProgress
        v-if="hasProgress"
        :amendment="amendment"
        :label-of="labelOf"
        :status-of="statusOf"
        :awaits-admission-of="awaitsAdmissionOf"
      />
      <div v-else class="flex items-center">
        <UBadge
          v-if="statusLine.type === 'review'"
          :color="statusLine.view.color"
          variant="subtle"
          :icon="statusLine.view.icon"
          :label="t(`amendment.review.badges.${statusLine.view.key}`)"
        />
        <CommonStatusBadge v-else kind="amendment" :value="amendment.status" />
      </div>
    </header>

    <UAlert
      v-if="reasons.length > 0"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      role="alert"
      :title="t('amendment.composer.errorsTitle')"
    >
      <template #description>
        <ul class="list-disc ps-5">
          <li v-for="reason in reasons" :key="reason">
            {{ t(amendmentErrorKey(reason)) }}
          </li>
        </ul>
      </template>
    </UAlert>

    <!-- 2. What changes: the passage only. -->
    <section class="flex flex-col gap-2">
      <h3 class="text-highlighted text-sm font-semibold">
        {{ t("amendment.detail.whatChanges") }}
      </h3>
      <AmendmentGlobalReplace
        v-slot="{ ops: shownOps }"
        :amendment="amendment"
        :base="base"
      >
        <!-- Text a step smaller than the reader's, and the excerpt's
             headings at most a little over it (their bar and colours stay),
             so the change shows sooner in a narrow column. -->
        <div
          ref="diffBox"
          class="border-default rounded-md border p-3 sm:p-4 [--cx-heading-1-size:1.125rem] [--cx-heading-2-size:1rem] [--cx-heading-3-size:1rem] [&_.rich-text]:text-base/relaxed [&_[data-cx-level]]:leading-snug lg:max-xl:[&_.rich-text]:text-sm/relaxed"
        >
          <ContentAmendmentDiff
            :id="amendment.id"
            :base="base"
            :ops="shownOps"
            :context="1"
          />
        </div>
      </AmendmentGlobalReplace>
      <UButton
        v-if="amendment.ops.length > 0"
        class="self-start"
        icon="i-lucide-file-search"
        color="neutral"
        variant="outline"
        size="sm"
        :label="t('amendment.detail.showInText')"
        @click="emit('locate', amendment)"
      />
    </section>

    <!-- 3. Why. -->
    <section class="flex flex-col gap-2">
      <h3 class="text-highlighted text-sm font-semibold">
        {{ t("amendment.detail.why") }}
      </h3>
      <p
        v-if="amendment.justification"
        class="content-font text-default text-sm whitespace-pre-line"
        :lang="CONTENT_LANG"
      >
        {{ amendment.justification }}
      </p>
      <p v-else class="text-muted text-sm">
        {{ t("amendment.detail.noJustification") }}
      </p>
      <!-- Reaching it marks the amendment read (useAutoReadMark). -->
      <div :key="amendment.id" ref="readEnd" aria-hidden="true" class="h-px" />
    </section>

    <!-- 4. What is the viewer's turn. Never folded. -->
    <AmendmentReviewPanel
      :amendment="amendment"
      :amendments-url="amendmentsUrl"
      :label-of="labelOf"
      :status-of="statusOf"
      :awaits-admission-of="awaitsAdmissionOf"
      :final-voted="Boolean(document.finalVote)"
      @edit="emit('edit', $event)"
      @replaced="emit('replaced', $event)"
      @corrected="onCorrected"
      @updated="emit('updated', $event)"
      @changed="emit('changed')"
      @settled="onReviewSettled"
    />

    <!-- The exceptional corrections, beside the review while it waits for
         the viewer; under «Ver detalles» once nothing does (E-065). -->
    <template v-if="correctionsInFront">
      <AmendmentValidationUndo
        v-if="amendment.can.unvalidate"
        :amendment="amendment"
        :url="url"
        @updated="emit('updated', $event)"
        @corrected="onCorrected"
        @conflict="emit('changed')"
        @settled="onReviewSettled"
      />

      <AmendmentReclassify
        v-if="canReclassify"
        :amendment="amendment"
        :url="url"
        @updated="emit('updated', $event)"
        @conflict="emit('changed')"
      />

      <AmendmentAuthorsChange
        v-if="canChangeAuthors"
        :amendment="amendment"
        :url="url"
        @updated="emit('updated', $event)"
        @conflict="emit('changed')"
      />
    </template>

    <AmendmentPositionPanel
      v-if="positionTurn"
      :amendment="amendment"
      :url="url"
      :document="document"
      :clashes="acceptClashes"
      :withdraws="acceptWithdraws"
      :transactable="canTransact && transactAny"
      :by-id="byId"
      @updated="emit('updated', $event)"
      @conflict="emit('changed')"
      @transact="emit('transact', $event)"
      @open="emit('select', $event)"
    />

    <!-- An inclusion proposed on this transactional and still open. -->
    <TransactionalRevisionPanel
      v-if="amendment.openRevision"
      :amendment="amendment"
      :base="base"
      :amendments-url="amendmentsUrl"
      :label-of="labelOf"
      @updated="emit('updated', $event)"
    />

    <!-- Transactionals over this one that wait for the viewer's answer. -->
    <section
      v-if="transactionalsToAnswer.length > 0"
      class="flex flex-col gap-2"
    >
      <h3 class="text-highlighted text-sm font-semibold">
        {{ t("amendment.detail.transactionalsOver") }}
      </h3>
      <TransactionalAuthorAnswer
        v-for="item in transactionalsToAnswer"
        :key="item.id"
        :transactional="item"
        :source="amendment"
        :primary="item.id === firstTurnId"
        :amendments-url="amendmentsUrl"
        :actor-member-id="member?.id ?? null"
        :label-of="labelOf"
        :status-of="statusOf"
        :amendment-of="amendmentOf"
        :base="base"
        @updated="emit('updated', $event)"
        @conflict="emit('changed')"
        @select="emit('select', $event)"
      />
    </section>

    <AmendmentAcceptances
      v-if="acceptancesTurn"
      :amendment="amendment"
      :url="url"
      :actor-member-id="member?.id ?? null"
      :sources="sources"
      :label-of="labelOf"
      :presenters="documentPresenters"
      @updated="emit('updated', $event)"
      @conflict="emit('changed')"
    />

    <!-- The account's own notes on it, about all of it. -->
    <AmendmentNotes :amendment="amendment" :amendments-url="amendmentsUrl" />

    <!-- Everything else, folded. -->
    <div class="flex flex-col gap-4">
      <UButton
        color="neutral"
        variant="outline"
        size="sm"
        class="self-start"
        :icon="detailsOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
        :label="
          detailsOpen
            ? t('amendment.detail.hideDetails')
            : t('amendment.detail.showDetails')
        "
        :aria-expanded="detailsOpen"
        :aria-controls="detailsId"
        @click="detailsOpen = !detailsOpen"
      />
      <div v-if="detailsOpen" :id="detailsId" class="flex flex-col gap-5">
        <!-- Validated, nothing waiting: the corrections, folded (E-065). -->
        <template v-if="!correctionsInFront">
          <AmendmentValidationUndo
            v-if="amendment.can.unvalidate"
            :amendment="amendment"
            :url="url"
            @updated="emit('updated', $event)"
            @corrected="onCorrected"
            @conflict="emit('changed')"
            @settled="onReviewSettled"
          />

          <AmendmentReclassify
            v-if="canReclassify"
            :amendment="amendment"
            :url="url"
            @updated="emit('updated', $event)"
            @conflict="emit('changed')"
          />

          <AmendmentAuthorsChange
            v-if="canChangeAuthors"
            :amendment="amendment"
            :url="url"
            @updated="emit('updated', $event)"
            @conflict="emit('changed')"
          />
        </template>

        <section class="flex flex-col gap-2">
          <h3 class="text-highlighted text-sm font-semibold">
            {{ t("amendment.detail.authors") }}
          </h3>
          <div class="flex flex-col gap-1.5">
            <div v-if="authors.main" class="flex flex-wrap items-center gap-2">
              <CommonMemberBadge :member="authors.main" show-name wrap />
              <span v-if="authors.marked" class="text-dimmed text-xs">
                {{ t("amendment.detail.mainAuthor") }}
              </span>
            </div>
            <CommonMemberBadge
              v-for="author in authors.others"
              :key="author.id"
              :member="author"
              show-name
              wrap
            />
            <p v-if="amendment.submittedAt" class="text-muted text-xs">
              {{
                t("amendment.detail.submittedAt", {
                  date: formatDateTime(amendment.submittedAt, { locale }),
                })
              }}
            </p>
            <div
              v-if="
                amendment.late ||
                amendment.changeKinds.length > 0 ||
                (!awaitingDecision && showAmendmentAdmission(amendment))
              "
              class="flex flex-wrap items-center gap-1.5"
            >
              <UBadge
                v-if="amendment.late"
                color="warning"
                variant="subtle"
                size="md"
                icon="i-lucide-clock-alert"
                :label="
                  amendment.admission === 'admitted'
                    ? t('amendment.lateAdmitted')
                    : t('amendment.late')
                "
              />
              <CommonStatusBadge
                v-if="!awaitingDecision && showAmendmentAdmission(amendment)"
                kind="admission"
                :value="amendment.admission"
              />
              <UBadge
                v-for="change in amendment.changeKinds"
                :key="change"
                color="neutral"
                variant="soft"
                size="md"
                :label="t(`amendment.changeKinds.${change}`)"
              />
            </div>
          </div>
        </section>

        <section v-if="decided" class="flex flex-col gap-2">
          <h3 class="text-highlighted text-sm font-semibold">
            {{ t("amendment.detail.outcome") }}
          </h3>
          <p
            v-if="
              amendment.status === 'approved' &&
              amendment.approvalMethod === 'proponent'
            "
            class="text-sm"
          >
            {{
              amendment.position?.recordedBy === "auto"
                ? t("amendment.detail.approvedAuto")
                : amendment.position?.recordedBy === "mesa"
                  ? t(
                      positionRecorderKey(
                        amendment.position,
                        APPROVED_BY_RECORDER_KEYS,
                      ),
                    )
                  : t("amendment.detail.approvedByPresenter")
            }}
          </p>
          <p
            v-else-if="
              amendment.status === 'approved' && amendment.approvalMethod
            "
            class="text-sm"
          >
            {{
              t("amendment.detail.approvedBy", {
                method: t(
                  `amendment.approvalMethods.${amendment.approvalMethod}`,
                ),
              })
            }}
          </p>
          <p v-else-if="amendment.status === 'transacted'" class="text-sm">
            <!-- Replaced: which transactional took its place. -->
            <!-- The transactional that replaced it opens, with a preview. -->
            <i18n-t
              v-if="replacedBy.length > 0"
              keypath="amendment.detail.replacedBy"
              :plural="replacedBy.length"
              tag="span"
              scope="global"
            >
              <template #list>
                <AmendmentCodeLinks :ids="replacedBy" :label-of="labelOf" />
              </template>
            </i18n-t>
            <template v-else>
              {{ t("amendment.detail.replacedByUnknown") }}
            </template>
          </p>
          <UButton
            v-if="amendment.status === 'transacted' && standIn"
            icon="i-lucide-git-merge"
            color="neutral"
            variant="outline"
            size="sm"
            class="self-start"
            :label="
              t('amendment.detail.transactStandIn', {
                code: labelOf(standIn.id),
              })
            "
            :disabled="busy !== null"
            @click="emit('transact', [standIn.id])"
          />
          <!-- Closed by a main author's rejection: who said no. -->
          <p v-if="rejectedByAuthors && rejectedBy" class="text-sm">
            {{
              t("amendment.detail.rejectedByAuthors", { members: rejectedBy })
            }}
          </p>
          <p v-else-if="closedBecause" class="text-sm">
            {{ closedBecause }}
          </p>
          <p v-if="amendment.decidedAt" class="text-muted text-xs">
            {{
              t("amendment.detail.decidedAt", {
                date: formatDateTime(amendment.decidedAt, { locale }),
              })
            }}
          </p>
          <p
            v-if="amendment.outcomeNote"
            class="text-default text-sm whitespace-pre-line"
          >
            {{ amendment.outcomeNote }}
          </p>
          <AmendmentVoteSummary
            v-if="amendment.outcomeVote"
            :vote="amendment.outcomeVote"
          />
        </section>

        <!-- The main presenter's answer, for those who only read it. -->
        <AmendmentPositionPanel
          v-if="showPosition && !positionTurn"
          :amendment="amendment"
          :url="url"
          :document="document"
          :clashes="acceptClashes"
          :withdraws="acceptWithdraws"
          :transactable="canTransact && transactAny"
          :by-id="byId"
          @updated="emit('updated', $event)"
          @conflict="emit('changed')"
          @transact="emit('transact', $event)"
          @open="emit('select', $event)"
        />

        <section v-if="overlaps.length > 0" class="flex flex-col gap-2">
          <h3 class="text-highlighted text-sm font-semibold">
            {{ t("amendment.detail.overlaps") }}
          </h3>
          <ul class="flex flex-wrap gap-2">
            <li v-for="overlap in overlaps" :key="overlap.id">
              <UButton
                size="xs"
                :color="
                  overlap.kind === 'same_position' ? 'neutral' : 'warning'
                "
                variant="soft"
                icon="i-lucide-layers"
                :label="`${labelOf(overlap.id)} · ${t(`amendment.detail.overlapKinds.${overlap.kind}`)}`"
                @click="emit('select', overlap.id)"
              />
            </li>
          </ul>
          <UButton
            v-if="overlapSources.length >= 2"
            class="self-start"
            icon="i-lucide-git-merge"
            color="neutral"
            variant="outline"
            size="xs"
            :label="t('amendment.detail.transactOverlaps')"
            @click="emit('transact', overlapSources)"
          />
        </section>

        <section
          v-if="
            amendment.sourceIds.length > 0 ||
            transactedInIds.length > 0 ||
            transactionalsAnswered.length > 0
          "
          class="flex flex-col gap-2"
        >
          <h3 class="text-highlighted text-sm font-semibold">
            {{ t("amendment.detail.transactional") }}
          </h3>
          <div
            v-if="amendment.sourceIds.length > 0"
            class="flex flex-wrap items-center gap-2"
          >
            <span class="text-muted text-sm">{{
              t("amendment.detail.sources")
            }}</span>
            <UButton
              v-for="id in amendment.sourceIds"
              :key="id"
              size="xs"
              color="secondary"
              variant="soft"
              icon="i-lucide-git-merge"
              :label="labelOf(id)"
              @click="emit('select', id)"
            />
          </div>
          <div
            v-if="transactedInIds.length > 0"
            class="flex flex-wrap items-center gap-2"
          >
            <span class="text-muted text-sm">
              {{ t("amendment.detail.transactedIn") }}
            </span>
            <UButton
              v-for="id in transactedInIds"
              :key="id"
              size="xs"
              color="secondary"
              variant="soft"
              icon="i-lucide-git-merge"
              :label="labelOf(id)"
              @click="emit('select', id)"
            />
          </div>
          <!-- Transactionals over this one: what its main author answered. -->
          <template v-if="transactionalsAnswered.length > 0">
            <p class="text-muted text-sm">
              {{ t("amendment.detail.transactionalsOver") }}
            </p>
            <TransactionalAuthorAnswer
              v-for="item in transactionalsAnswered"
              :key="item.id"
              :transactional="item"
              :source="amendment"
              :primary="false"
              :amendments-url="amendmentsUrl"
              :actor-member-id="member?.id ?? null"
              :label-of="labelOf"
              :status-of="statusOf"
              :amendment-of="amendmentOf"
              :base="base"
              @updated="emit('updated', $event)"
              @conflict="emit('changed')"
              @select="emit('select', $event)"
            />
          </template>
        </section>

        <!-- The parties of a transactional, once nobody here answers. -->
        <AmendmentAcceptances
          v-if="amendment.kind === 'transactional' && !acceptancesTurn"
          :amendment="amendment"
          :url="url"
          :actor-member-id="member?.id ?? null"
          :sources="sources"
          :label-of="labelOf"
          :presenters="documentPresenters"
          @updated="emit('updated', $event)"
          @conflict="emit('changed')"
        />

        <AmendmentRelations
          v-if="showRelations"
          :amendment="amendment"
          :relations="relations"
          :candidates="candidates"
          :label-of="labelOf"
          :amendments-url="amendmentsUrl"
          :can-manage="canManageRelations"
          @changed="emit('changed')"
          @select="emit('select', $event)"
        />

        <!-- AmendmentHistory carries its own «Historial» heading (M-061). -->
        <AmendmentHistory
          :url="url"
          :version="historyVersion"
          :decisions-url="decisionsUrl"
          :members="historyMembers"
          :label-of="historyLabelOf"
        />
      </div>
    </div>

    <footer
      v-if="showFooter"
      ref="footer"
      class="border-default bg-default sticky bottom-0 -mx-1 flex flex-col gap-2 border-t px-1 pt-3 pb-1"
    >
      <UAlert
        v-if="showSubmit && lateOnSend"
        color="warning"
        variant="subtle"
        icon="i-lucide-clock-alert"
        :title="t('amendment.composer.lateTitle')"
        :description="t('amendment.composer.lateWarning')"
      />

      <div
        v-if="confirming"
        class="flex flex-wrap items-center gap-2"
        role="group"
        :aria-labelledby="confirmQuestionId"
      >
        <span :id="confirmQuestionId" class="text-sm">
          {{
            confirming === "delete"
              ? t("amendment.detail.deleteConfirm")
              : withdrawConfirm
          }}
        </span>
        <UButton
          ref="confirmButton"
          color="error"
          size="sm"
          :loading="busy === confirming"
          :label="
            confirming === 'delete'
              ? t('amendment.actions.delete')
              : t('amendment.actions.withdraw')
          "
          @click="confirming === 'delete' ? remove() : withdraw()"
        />
        <UButton
          color="neutral"
          variant="ghost"
          size="sm"
          :disabled="busy !== null"
          :label="t('amendment.actions.cancel')"
          @click="cancelConfirm"
        />
      </div>

      <div v-else class="flex flex-wrap items-center gap-2">
        <UButton
          v-if="showEdit"
          icon="i-lucide-pencil"
          color="neutral"
          variant="outline"
          size="sm"
          :label="t('amendment.actions.edit')"
          :disabled="busy !== null"
          @click="emit('edit', amendment)"
        />
        <!-- Below sm, «Retirar» and the transaction actions share one «Más»
             menu, so the sticky footer keeps to one row. -->
        <UDropdownMenu v-if="moreMenu" :items="moreMenu">
          <UButton
            ref="moreButton"
            icon="i-lucide-ellipsis"
            trailing-icon="i-lucide-chevron-down"
            color="neutral"
            variant="outline"
            size="sm"
            :label="t('amendment.actions.more')"
            :disabled="busy !== null"
          />
        </UDropdownMenu>
        <UButton
          v-if="amendment.can.withdraw && !moreMenu"
          ref="withdrawButton"
          icon="i-lucide-undo-2"
          color="neutral"
          variant="outline"
          size="sm"
          :label="t('amendment.actions.withdraw')"
          :disabled="busy !== null"
          @click="askConfirm('withdraw', 'withdraw')"
        />
        <!-- Proposing a transactional and including it in an open one: one
             menu when both apply, so the footer keeps to one row. The open
             transactionals to include it in exist only for one it may
             transact, so they always go in the menu. -->
        <UDropdownMenu v-if="transactMenu && !moreMenu" :items="transactMenu">
          <UButton
            icon="i-lucide-git-merge"
            trailing-icon="i-lucide-chevron-down"
            color="neutral"
            variant="outline"
            size="sm"
            :label="t('amendment.detail.transactMenu')"
            :disabled="busy !== null"
          />
        </UDropdownMenu>
        <UButton
          v-else-if="transactable && !moreMenu"
          icon="i-lucide-git-merge"
          color="neutral"
          variant="outline"
          size="sm"
          :label="t('amendment.detail.transact')"
          :disabled="busy !== null"
          @click="emit('transact', [amendment.id])"
        />
        <UButton
          v-if="includable && !transactMenu && !moreMenu"
          icon="i-lucide-git-pull-request-arrow"
          color="neutral"
          variant="outline"
          size="sm"
          :label="t('transactional.revision.includeMore')"
          :disabled="busy !== null"
          @click="emit('include', amendment.id, [])"
        />
        <UButton
          v-if="canEditDraft"
          ref="deleteButton"
          icon="i-lucide-trash-2"
          color="error"
          variant="ghost"
          size="sm"
          :label="t('amendment.actions.delete')"
          :disabled="busy !== null"
          @click="askConfirm('delete', 'delete')"
        />
        <UButton
          v-if="showSubmit"
          icon="i-lucide-send"
          size="sm"
          class="ms-auto"
          :loading="busy === 'submit'"
          :disabled="busy !== null"
          :label="t('amendment.actions.submit')"
          @click="submit"
        />
      </div>
    </footer>
  </article>
</template>
