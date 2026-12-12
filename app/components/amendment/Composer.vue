<script setup lang="ts">
import {
  GLOBAL_REPLACE_MAX_LENGTH,
  JUSTIFICATION_MAX_LENGTH,
} from "~~/shared/constants/amendment";
import { isPastDeadline } from "~~/shared/utils/calendar";
import { createId } from "@paralleldrive/cuid2";
import type { Editor } from "@tiptap/core";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import type {
  AmendmentComposerAuthorsDto,
  AmendmentDraftBody,
  AmendmentDto,
  DocumentDto,
  MemberRef,
} from "~~/shared/types/api";
import type { AmendmentOp, Block } from "~~/shared/types/content";
import { useAmendmentAuthorMembers } from "~/composables/members/useAmendmentAuthorMembers";
import type { TextPoint, TextSpan } from "~/composables/document/documentLinks";
import { blocksToEditor, editorToBlocks } from "~~/shared/utils/content/editor";
import { orderMembers } from "~~/shared/utils/memberOrder";
import {
  globalReplaceOps,
  touchedBlockIds,
  validateOps,
} from "~~/shared/utils/content/ops";
import {
  amendmentErrorKey,
  amendmentErrorReasons,
  amendmentLateOnSend,
  amendmentSentNotice,
  amendmentsOnBlocks,
  changedBlockCount,
  composerAuthorMemberIds,
  composerAuthorSeed,
  composerAuthorSet,
  composerDocumentSeed,
  composerStartBlockId,
  composerEditSettler,
  composerIssues,
  composerMainAuthor,
  composerSyncState,
  documentAmendmentOps,
  seedComposerFromDraft,
  type AmendmentComposerMode,
} from "~/composables/amendment/workspace";
import { useLeaveGuard } from "~/composables/shell/useLeaveGuard";
import {
  isAmendmentComposerCopy,
  type AmendmentComposerCopy,
} from "~/composables/amendment/draftCopy";
import { useDraftCopy } from "~/composables/amendment/useDraftCopy";

/**
 * Presents an amendment. It takes the place of the text and the list (the
 * whole width; the whole screen on a phone) and has two parts:
 *
 * - on the left, the whole published text in an editor, opened where the
 *   reader was (`startBlockId`). The author edits it like any text: nobody
 *   says whether a change modifies, adds or suppresses, the difference with
 *   the base does (`documentAmendmentOps`, formatting included). Everything
 *   changed in one go is one amendment with one justification;
 * - on the right (below on a phone), a panel that stays in view with three
 *   questions: what kind of amendment it is (content or form, content for a
 *   new one), who presents it (alone or with other members, and then
 *   who the main author is) and why (optional). Under them, how many
 *   paragraphs change and "Revisar y enviar" (on a narrower screen, a bar kept at the foot of
 *   the screen while the composer is on it).
 *
 * "Revisar y enviar" shows the changes as everybody else will see them, what
 * is still missing in plain words, the late notices, and "Guardar borrador"
 * and "Enviar". Sending goes to the Secretaría, which checks it before anyone
 * else sees it. A draft sent back for correction shows the Secretaría's note
 * on top.
 *
 * Another way to amend opens here from its link in the page, with its own
 * form in place of the editor: one word changed everywhere (`global`,
 * globalReplaceOps).
 *
 * A stored draft opens with the text as it leaves it (its operations
 * applied), so the author goes on editing; saving diffs it against the base
 * again.
 *
 * The difference is worked out a moment after the author stops typing, never
 * on each keystroke: a long text would stutter.
 *
 * The optimistic-lock token only moves with this composer's own saves. When
 * someone else saves the draft (or a save is refused with 409), the author
 * chooses: load the stored version (`reload`, the parent remounts the
 * composer) or overwrite it with theirs after confirming.
 *
 * Leaving with changes that were not saved asks first. Until they are
 * saved or sent, this browser keeps a copy of them (`useDraftCopy`): a phone
 * that discards the tab loses nothing, and reopening the composer offers
 * «Recuperar» once.
 */
const props = withDefaults(
  defineProps<{
    base: Block[];
    document: DocumentDto;
    /** Base URL of the document's amendments: .../amendments. */
    amendmentsUrl: string;
    /** What a new amendment writes. */
    mode?: AmendmentComposerMode;
    /** Base block the editor opens at: where the reader was. */
    startBlockId?: string | null;
    /**
     * Text the reader had selected there: the editor opens with it
     * selected, ready to be written over.
     */
    startSelection?: TextSpan | null;
    /** Draft being edited (its latest version, kept fresh by the parent). */
    draft?: AmendmentDto | null;
    /**
     * The draft's real authors, read by the parent before the composer
     * opens when `draft` names offices of the CEA only as the generic
     * "CEA": here they show one by one. Null when `draft.authors` are the
     * real ones already.
     */
    draftAuthors?: AmendmentComposerAuthorsDto | null;
    /**
     * The document's presented amendments as the viewer sees them, to say
     * which ones already act on the paragraphs being changed.
     */
    others?: AmendmentDto[];
    /** "12 · CEUM 4" for one of them. */
    labelOf?: (id: string) => string;
  }>(),
  {
    mode: "document",
    startBlockId: null,
    startSelection: null,
    draft: null,
    draftAuthors: null,
    others: () => [],
    labelOf: undefined,
  },
);

const emit = defineEmits<{
  close: [];
  saved: [amendment: AmendmentDto];
  submitted: [amendment: AmendmentDto];
  /** A save was refused: the parent refetches the list. */
  conflict: [];
  /** Load the stored version: the parent refetches and remounts the composer. */
  reload: [];
}>();

const { t } = useI18n();
const api = useApi();
const toast = useToast();
const { member, can, seesExecutiveMembers } = useMe();
const uid = useId();
const isDesktop = useMediaQuery("(min-width: 1024px)");

// State ----------------------------------------------------------------------
// Seeded once from `draft`. Later copies of it never replace the text nor the
// lock token: see the sync state below.

const seed = props.draft
  ? seedComposerFromDraft(props.base, props.draft)
  : null;

/** Fixed for the life of the composer: each way to amend opens its own. */
const mode: AmendmentComposerMode = seed?.mode ?? props.mode;

/** The untouched text as the editor gives it back, to tell real changes. */
function editorEcho(blocks: Block[]): Block[] {
  try {
    return editorToBlocks(blocksToEditor(blocks), createId);
  } catch {
    return [];
  }
}

const documentSeed: Block[] =
  mode === "document" ? (seed?.edited ?? composerDocumentSeed(props.base)) : [];
const settle = composerEditSettler(
  documentSeed,
  mode === "document" ? editorEcho(documentSeed) : [],
);

/** The whole text as the author has it in the editor. */
const edited = shallowRef<Block[]>(documentSeed);
const find = ref(seed?.find ?? "");
const replacement = ref(seed?.replace ?? "");
/**
 * Content or form: a new amendment starts as content, the usual case; a
 * stored draft keeps its own.
 */
const kind = ref<"partial" | "formal" | null>(
  props.draft?.kind === "formal" ? "formal" : "partial",
);
const justification = ref(props.draft?.justification ?? "");

const draftId = ref<string | null>(props.draft?.id ?? null);
const updatedAt = ref<string | null>(props.draft?.updatedAt ?? null);

const canActOnBehalf = computed(() => props.document.can.moderate);
/** A new amendment: no stored draft when the composer opened. */
const isNew = !props.draft;
// The real authors when the draft's own are redacted: whoever edits a
// draft sees which offices of the CEA present it, and which is the main
// author.
const seedAuthors = props.draftAuthors?.authors ?? props.draft?.authors ?? [];
const authorSeed = composerAuthorSeed(
  seedAuthors.map((author) => author.id),
  member.value?.id ?? null,
  (props.draftAuthors ?? props.draft)?.mainAuthorId ?? null,
);
/**
 * Picked by a moderator only. A stored draft keeps its presenting member
 * unless the moderator picks another one: nothing is sent on its behalf.
 */
const onBehalfOfMemberId = ref<string | undefined>(
  authorSeed.onBehalfOfMemberId,
);
const coAuthorIds = ref<string[]>(authorSeed.coAuthorIds);
const mainAuthorId = ref<string | undefined>(
  authorSeed.mainAuthorId ?? undefined,
);
/**
 * Editing a draft the actor's member does not present (a moderator): the
 * picker holds every member presenting it, not "the others", and there is
 * no "alone or with others" to choose.
 */
const editingOthers = !isNew && authorSeed.keptMemberId === null;
/** "Con otros miembros": the picker shows and its members count. */
const withOthers = ref(coAuthorIds.value.length > 0);
/**
 * Said under the picker to an account that does not see the CEA offices:
 * it names them here one by one, and everywhere else they read as "CEA".
 */
const coAuthorsHelp = computed(() => {
  if (seesExecutiveMembers.value) return undefined;
  return [...(members.value ?? []), ...seedAuthors].some(
    (item) => item.kind === "executive",
  )
    ? t("amendment.composer.who.ceaOutside")
    : undefined;
});
const sentCoAuthorIds = computed(() =>
  editingOthers || withOthers.value ? coAuthorIds.value : [],
);

// Operations -----------------------------------------------------------------
// Worked out a moment after the last change (`scheduleOps`), and right away
// before reviewing, saving or leaving (`refreshOps`).

interface EditorHandle {
  flush: () => void;
  focus: () => void;
  editor?: Editor;
  /** Room the floating toolbar takes over the text, in px. */
  toolbarRoom?: () => number;
}
const editorRef = useTemplateRef<EditorHandle>("editor");

/**
 * Ids for blocks the difference has to renew, handed out in the same order
 * each time: the same text gives the same operations, so an unchanged text
 * never looks changed.
 */
const idPool: string[] = [];
function pooledIds(): () => string {
  let next = 0;
  return () => {
    idPool[next] ??= createId();
    next += 1;
    return idPool[next - 1]!;
  };
}

function computeOps(): AmendmentOp[] {
  if (mode === "document") {
    return documentAmendmentOps(props.base, settle(edited.value), pooledIds());
  }
  return find.value.trim()
    ? globalReplaceOps(props.base, find.value.trim(), replacement.value)
    : [];
}

const ops = shallowRef<AmendmentOp[]>(computeOps());

function refreshOps(): void {
  editorRef.value?.flush();
  ops.value = computeOps();
}

// A long text waits longer, so typing never stutters.
const scheduleOps = useDebounceFn(
  () => {
    ops.value = computeOps();
  },
  props.base.length > 150 ? 600 : 200,
);

const serverReasons = ref<string[]>([]);
watch([edited, find, replacement], () => {
  serverReasons.value = [];
  void scheduleOps();
});

const occurrences = computed(() => ({
  count: ops.value.length,
  blocks: new Set(touchedBlockIds(ops.value)).size,
}));
const changedCount = computed(() => changedBlockCount(ops.value));

/**
 * Undecided amendments that already act on the paragraphs this one changes:
 * read them before proposing the same thing again.
 */
const sameParagraphs = computed(() =>
  mode === "document"
    ? amendmentsOnBlocks(
        props.others,
        touchedBlockIds(ops.value),
        draftId.value,
      )
    : [],
);

/** What the author still has to do before anything is saved. */
const issues = computed(() =>
  composerIssues({
    mode,
    kind: kind.value,
    ops: ops.value,
    find: find.value,
    replacement: replacement.value,
  }),
);
/** The ones about the text itself: with any, there is nothing to show. */
const textIssues = computed(() =>
  issues.value.filter((issue) => issue !== "kind_missing"),
);

const opReasons = computed<string[]>(() => {
  if (textIssues.value.length > 0) return [];
  return [...new Set(validateOps(props.base, ops.value).map((e) => e.reason))];
});

// Sync with the stored draft ---------------------------------------------------

const busy = ref<"save" | "submit" | null>(null);
/** A save was refused (409, or 404 when it is gone or hidden now). */
const conflicted = ref(false);
const confirmingOverwrite = ref(false);
const reloading = ref(false);

const syncState = computed(() =>
  composerSyncState({
    draftId: draftId.value,
    token: updatedAt.value,
    remote: props.draft,
    conflicted: conflicted.value,
    documentOpen:
      props.document.status === "published" &&
      props.document.amendable &&
      !props.document.finalVote,
  }),
);

watch(syncState, (state) => {
  if (state !== "remote_newer") confirmingOverwrite.value = false;
});

// «Seguir con la mía» asks first: the question names its group, its
// confirm button takes the focus, and cancelling gives it back (ACC-ENM-9).
const overwriteQuestionId = useId();
const overwriteButton = useTemplateRef<{ $el?: HTMLElement }>(
  "overwriteButton",
);
const keepMineButton = useTemplateRef<{ $el?: HTMLElement }>("keepMineButton");

async function askOverwrite(): Promise<void> {
  confirmingOverwrite.value = true;
  await nextTick();
  overwriteButton.value?.$el?.focus();
}

async function cancelOverwrite(): Promise<void> {
  confirmingOverwrite.value = false;
  await nextTick();
  keepMineButton.value?.$el?.focus();
}

function loadRemote(): void {
  reloading.value = true;
  // The author chose the stored version over theirs: nothing to ask.
  finished = true;
  discardCopy();
  emit("reload");
}

/** Keeps this version: takes the stored token, then saves over it. */
async function overwrite(): Promise<void> {
  const remote = props.draft;
  if (!remote || remote.id !== draftId.value) return;
  updatedAt.value = remote.updatedAt;
  conflicted.value = false;
  confirmingOverwrite.value = false;
  await saveDraft();
}

// Presenting moves the draft on (status and token): not a conflict. During a
// plain save the live list can deliver this save's own token before the
// response does, so a brief "remote newer" is not someone else's change.
// overwrite() adopts the remote token first, so nothing real is hidden.
const showSync = computed(
  () =>
    syncState.value !== "in_sync" &&
    busy.value !== "submit" &&
    !(busy.value === "save" && !conflicted.value),
);

const syncDescription = computed(() => {
  switch (syncState.value) {
    case "remote_newer":
      return conflicted.value
        ? t("amendment.composer.sync.remote_newer.refused")
        : t("amendment.composer.sync.remote_newer.description");
    case "conflict":
      return t("amendment.composer.sync.conflict.description");
    case "not_editable":
      return t("amendment.composer.sync.not_editable.description");
    default:
      return undefined;
  }
});

// Titles and notices -------------------------------------------------------------

/** The note of a draft the Secretaría sent back for correction. */
const correctionNote = computed(() =>
  props.draft?.reviewState === "correction_requested"
    ? props.draft.correctionNote
    : null,
);

const title = computed(() => {
  if (correctionNote.value) return t("amendment.composer.titleCorrection");
  if (props.draft) return t("amendment.composer.titleEdit");
  return mode === "document"
    ? t("amendment.composer.titleNew")
    : t(`amendment.composer.modes.${mode}`);
});
const intro = computed(() =>
  mode === "document"
    ? t("amendment.composer.intro")
    : t(`amendment.composer.modeDescriptions.${mode}`),
);

// The shared clock ticks every minute, so a window that closes while the
// page is open is seen as closed, and hydration matches the server.
const now = useAppNow();
const windowClosed = computed(() => {
  const closesAt = toDate(props.document.window.closesAt);
  // The closing minute is still on time (isPastDeadline).
  return Boolean(closesAt && isPastDeadline(closesAt, now.value));
});
/**
 * Sending now makes it late. A correction keeps the timing of its first
 * presentation (as the server does), whatever the window says today.
 */
const lateOnSend = computed(() =>
  amendmentLateOnSend(props.draft, windowClosed.value),
);
const isCorrection = computed(
  () => props.draft?.reviewState === "correction_requested",
);
/** A correction that arrived late the first time and is still late. */
const lateKept = computed(() => isCorrection.value && lateOnSend.value);
/** A correction that arrived on time stays on time, deadline or not. */
const onTimeKept = computed(
  () => isCorrection.value && windowClosed.value && !lateOnSend.value,
);

// Who presents it ------------------------------------------------------------------

/**
 * A moderator presents on behalf of a member when their account has none, or
 * when it cannot present amendments of its own (no amendment:create). Only a
 * new amendment needs it: a stored draft keeps its presenting member.
 */
const onBehalfRequired = computed(
  () =>
    canActOnBehalf.value &&
    isNew &&
    (!member.value || !can(PERMISSION_KEYS.AMENDMENT_CREATE)),
);
const needsMember = computed(
  () => onBehalfRequired.value && !onBehalfOfMemberId.value,
);
const cannotPresent = computed(() => !member.value && !canActOnBehalf.value);
const syncBlocked = computed(() => syncState.value !== "in_sync");
/** The Mesa's own control, small and out of the way until it is used. */
const onBehalfOpen = ref(Boolean(onBehalfOfMemberId.value));

/**
 * Everyone presenting it: the presenting member of a new amendment (picked
 * on behalf, or the actor's own), the kept own member of a stored draft,
 * and the co-authors. With several, one must be the main author.
 */
const authorSet = computed(() =>
  composerAuthorSet({
    presentingMemberId: isNew
      ? (onBehalfOfMemberId.value ?? member.value?.id ?? null)
      : (onBehalfOfMemberId.value ?? null),
    keptMemberId: authorSeed.keptMemberId,
    coAuthorIds: sentCoAuthorIds.value,
  }),
);
const mainAuthor = computed(() =>
  composerMainAuthor(authorSet.value, mainAuthorId.value),
);
const mainAuthorBox = useTemplateRef<HTMLElement>("mainAuthorBox");

// The composer's own list: with the draft's real authors (`draftAuthors`),
// the one place where an account that does not see the executive offices
// reads them, to name them as authors.
const { data: members, status: membersStatus } = useAmendmentAuthorMembers();

/**
 * Never the generic "CEA": it is not a member anyone can add. The draft's
 * own authors are always there, so they show ticked and can be taken out:
 * an account whose list carries no offices (it may not name them) still
 * reads the ones on the draft it edits.
 */
const memberItems = computed(() => {
  const listed = addableMembers(members.value ?? []).filter(
    (item) => item.active,
  );
  const listedIds = new Set(listed.map((item) => item.id));
  const kept = addableMembers(seedAuthors).filter(
    (author) => !listedIds.has(author.id),
  );
  // Its own kind first: an asociado looks among the asociados, a sectorial
  // among the sectorials and an office among the offices.
  return orderMembers([...listed, ...kept], member.value?.kind ?? null).map(
    (item) => ({ ...memberMenuItem(item), disabled: false }),
  );
});
/**
 * Everyone but the actor's member (always kept) and, on a new amendment,
 * the presenting one (always included).
 */
const coAuthorItems = computed(() => {
  const presenting = isNew ? onBehalfOfMemberId.value : undefined;
  return memberItems.value.filter(
    (item) => item.value !== member.value?.id && item.value !== presenting,
  );
});

/** Members by id, to name them. */
const memberRefs = computed(() => {
  const refs = new Map<string, Pick<MemberRef, "acronym" | "name">>();
  for (const item of members.value ?? []) refs.set(item.id, item);
  for (const author of seedAuthors) refs.set(author.id, author);
  if (member.value) refs.set(member.value.id, member.value);
  return refs;
});
function memberName(id: string): string {
  const ref = memberRefs.value.get(id);
  return ref ? memberLabel(ref) : id;
}
const mainAuthorItems = computed(() =>
  authorSet.value.map((id) => ({ label: memberName(id), value: id })),
);

/** The member that presents it alone: the one picked on behalf, or the actor's. */
const soloMemberId = computed(
  () =>
    onBehalfOfMemberId.value ??
    (isNew ? member.value?.id : authorSeed.keptMemberId) ??
    null,
);
const whoItems = computed(() => {
  const solo = soloMemberId.value
    ? memberRefs.value.get(soloMemberId.value)
    : undefined;
  return [
    {
      label: solo
        ? t("amendment.composer.who.solo", { member: solo.acronym })
        : t("amendment.composer.who.soloUnknown"),
      value: "solo",
    },
    {
      label: t("amendment.composer.who.others"),
      description: t("amendment.composer.who.othersHint"),
      value: "others",
    },
  ];
});
function setWho(value: unknown): void {
  withOthers.value = value === "others";
}

const kindItems = computed(() =>
  (["partial", "formal"] as const).map((value) => ({
    label: t(`amendment.composer.kind.${value}`),
    description: t(`amendment.composer.kind.${value}Hint`),
    value,
  })),
);
function setKind(value: unknown): void {
  if (value === "partial" || value === "formal") kind.value = value;
}

/** Takes focus to the main author choice. */
async function focusMainAuthor(): Promise<void> {
  await nextTick();
  mainAuthorBox.value
    ?.querySelector<HTMLElement>('[role="radio"], input, button')
    ?.focus();
}

// Review -------------------------------------------------------------------------

const stage = ref<"edit" | "review">("edit");
/** "Revisar y enviar" was pressed: what is missing is said from then on. */
const attempted = ref(false);
const heading = useTemplateRef<HTMLElement>("heading");
const reviewHeading = useTemplateRef<HTMLElement>("reviewHeading");

const blocked = computed(
  () =>
    issues.value.length > 0 ||
    opReasons.value.length > 0 ||
    needsMember.value ||
    mainAuthor.value.missing ||
    cannotPresent.value ||
    syncBlocked.value,
);
const justificationEmpty = computed(() => !justification.value.trim());

/** What stops the amendment from being saved, in plain words. */
const problems = computed<string[]>(() => {
  const list = issues.value.map((issue) =>
    t(`amendment.composer.issues.${issue}`),
  );
  for (const reason of new Set([...opReasons.value, ...serverReasons.value])) {
    list.push(t(amendmentErrorKey(reason)));
  }
  if (needsMember.value) list.push(t("amendment.composer.onBehalfRequired"));
  if (mainAuthor.value.missing) {
    list.push(t("amendment.composer.mainAuthorRequired"));
  }
  return list;
});

/** Who presents it, by name, the main author marked when there are several. */
const authorNames = computed(() =>
  authorSet.value
    .map((id) =>
      mainAuthor.value.required && mainAuthor.value.value === id
        ? t("amendment.composer.review.mainMark", { member: memberName(id) })
        : memberName(id),
    )
    .join(", "),
);

const kindLabel = computed(() =>
  kind.value ? t(`amendment.composer.kind.${kind.value}`) : null,
);

async function openReview(): Promise<void> {
  refreshOps();
  attempted.value = true;
  stage.value = "review";
  await nextTick();
  reviewHeading.value?.focus();
}

async function backToEdit(): Promise<void> {
  stage.value = "edit";
  await nextTick();
  heading.value?.focus();
}

// Saving ---------------------------------------------------------------------

function draftBody(): Omit<AmendmentDraftBody, "kind"> & {
  kind: AmendmentDraftBody["kind"] | null;
} {
  return {
    kind: kind.value,
    ops: ops.value,
    justification: justification.value.trim(),
    // A co-author editing someone else's draft stays among its authors.
    authorMemberIds: composerAuthorMemberIds(
      sentCoAuthorIds.value,
      authorSeed.keptMemberId,
    ),
    mainAuthorMemberId: mainAuthor.value.value,
    globalReplace:
      mode === "global"
        ? { find: find.value.trim(), replace: replacement.value }
        : null,
    ...(onBehalfOfMemberId.value
      ? { onBehalfOfMemberId: onBehalfOfMemberId.value }
      : {}),
  };
}

// Unsaved changes: what would be saved now against what was saved last.
let savedSnapshot = JSON.stringify(draftBody());
/** Sent, or given up for the stored version: nothing left to ask about. */
let finished = false;

function hasUnsavedChanges(): boolean {
  if (finished) return false;
  refreshOps();
  return JSON.stringify(draftBody()) !== savedSnapshot;
}

function handleError(error: unknown, fallbackKey: string): void {
  serverReasons.value = amendmentErrorReasons(error);
  api.notifyError(error, fallbackKey);
  if (api.isConflict(error)) emit("conflict");
}

async function persist(): Promise<AmendmentDto | null> {
  refreshOps();
  attempted.value = true;
  serverReasons.value = [];
  if (mainAuthor.value.missing) void focusMainAuthor();
  const body = draftBody();
  if (blocked.value || body.kind === null) return null;

  const updating = Boolean(draftId.value && updatedAt.value);
  try {
    const saved = updating
      ? await api.send<AmendmentDto>(
          `${props.amendmentsUrl}/${draftId.value}`,
          { method: "PUT", body: { ...body, updatedAt: updatedAt.value } },
        )
      : await api.send<AmendmentDto>(props.amendmentsUrl, { body });
    draftId.value = saved.id;
    updatedAt.value = saved.updatedAt;
    conflicted.value = false;
    savedSnapshot = JSON.stringify(body);
    emit("saved", saved);
    return saved;
  } catch (error) {
    const status = api.errorStatus(error);
    if (updating && (status === 409 || status === 404)) {
      // Someone saved first, or the draft changed state or disappeared.
      // Keep this text and the old token: the author decides what to do.
      conflicted.value = true;
      emit("conflict");
      return null;
    }
    handleError(error, "amendment.composer.saveFailed");
    return null;
  }
}

async function saveDraft(): Promise<void> {
  busy.value = "save";
  try {
    const saved = await persist();
    if (saved) {
      toast.add({
        title: t("amendment.composer.saved"),
        color: "success",
        icon: "i-lucide-save",
      });
    }
  } finally {
    busy.value = null;
  }
}

async function present(): Promise<void> {
  attempted.value = true;
  busy.value = "submit";
  try {
    const saved = await persist();
    if (!saved) return;
    // A failed submit keeps the draft id, so trying again does not create
    // a second draft.
    const submitted = await api.send<AmendmentDto>(
      `${props.amendmentsUrl}/${saved.id}/submit`,
    );
    const notice = amendmentSentNotice(submitted);
    toast.add({
      title:
        notice === "public"
          ? t("amendment.detail.presented")
          : t("amendment.composer.submitted"),
      description: t(
        notice === "public"
          ? "amendment.detail.presentedDescription"
          : notice === "review_late"
            ? "amendment.composer.submittedLate"
            : "amendment.composer.submittedDescription",
      ),
      color: notice === "review_late" ? "warning" : "success",
      icon: "i-lucide-send",
    });
    finished = true;
    discardCopy();
    emit("submitted", submitted);
  } catch (error) {
    handleError(error, "amendment.composer.submitFailed");
  } finally {
    busy.value = null;
  }
}

// Leaving ------------------------------------------------------------------------

const leaveOpen = ref(false);

function requestClose(): void {
  if (busy.value !== null) return;
  if (hasUnsavedChanges()) {
    leaveOpen.value = true;
    return;
  }
  emit("close");
}

function discardAndClose(): void {
  leaveOpen.value = false;
  finished = true;
  discardCopy();
  emit("close");
}

/** Leaving may save the draft first when nothing stops it from saving. */
const canSaveOnLeave = computed(() => !blocked.value && kind.value !== null);

/**
 * «Guardar y salir» (UXM-6): saves the draft as «Guardar borrador» does and
 * closes. When saving fails (a conflict, a problem with the text) the
 * dialog closes and the composer stays, with what went wrong on view.
 */
async function saveAndClose(): Promise<void> {
  if (busy.value !== null) return;
  busy.value = "save";
  try {
    const saved = await persist();
    leaveOpen.value = false;
    if (!saved) return;
    finished = true;
    discardCopy();
    toast.add({
      title: t("amendment.composer.saved"),
      color: "success",
      icon: "i-lucide-save",
    });
    emit("close");
  } finally {
    busy.value = null;
  }
}

// The copy in this browser ---------------------------------------------------------
// What has not been saved, kept until it is saved, sent or discarded.

/** What the copy keeps now; null when nothing would be lost. */
function copySnapshot(): AmendmentComposerCopy | null {
  if (finished || JSON.stringify(draftBody()) === savedSnapshot) return null;
  return {
    ops: mode === "document" ? ops.value : [],
    find: find.value,
    replace: replacement.value,
    kind: kind.value,
    justification: justification.value,
    withOthers: withOthers.value,
    coAuthorIds: [...coAuthorIds.value],
    mainAuthorId: mainAuthorId.value ?? null,
    onBehalfOfMemberId: onBehalfOfMemberId.value ?? null,
  };
}

/**
 * A copy fits while it holds something to recover and its operations still
 * apply to the base.
 */
function copyFits(data: unknown): data is AmendmentComposerCopy {
  if (!isAmendmentComposerCopy(data)) return false;
  const written =
    data.justification.trim() !== "" ||
    (mode === "global" ? data.find.trim() !== "" : data.ops.length > 0);
  if (!written) return false;
  if (mode === "global" || data.ops.length === 0) return true;
  try {
    return validateOps(props.base, data.ops).length === 0;
  } catch {
    return false;
  }
}

const {
  offer: copyOffer,
  open: openCopy,
  recover: takeCopy,
  discard: discardCopy,
  dismiss: dismissCopy,
} = useDraftCopy<AmendmentComposerCopy>({
  composer: "amendment",
  documentId: () => props.document.id,
  // A new amendment's copy is per way to amend; a stored draft's, its own.
  scope: () => draftId.value ?? `new-${mode}`,
  // Saved for the first time: the copy under `new-…` goes, and the draft's
  // own key keeps what comes next.
  renamed: (from) => from === `new-${mode}`,
  stamp: () => ({
    baseVersionId: props.document.baseVersion?.id ?? null,
    token: updatedAt.value,
  }),
  snapshot: copySnapshot,
  track: [
    ops,
    find,
    replacement,
    kind,
    justification,
    withOthers,
    coAuthorIds,
    mainAuthorId,
    onBehalfOfMemberId,
    draftId,
    updatedAt,
  ],
  settle: refreshOps,
  accept: copyFits,
});

/** Puts the kept work back, over what the composer opened with. */
function recoverCopy(): void {
  const data = takeCopy();
  if (!data) return;
  // Whatever the editor still holds goes first, so it cannot land on top.
  editorRef.value?.flush();
  if (mode === "document") {
    edited.value = composerDocumentSeed(props.base, data.ops);
  } else {
    find.value = data.find;
    replacement.value = data.replace;
  }
  kind.value = data.kind;
  justification.value = data.justification;
  withOthers.value = data.withOthers;
  coAuthorIds.value = [...data.coAuthorIds];
  mainAuthorId.value = data.mainAuthorId ?? undefined;
  if (canActOnBehalf.value && data.onBehalfOfMemberId) {
    onBehalfOfMemberId.value = data.onBehalfOfMemberId;
    onBehalfOpen.value = true;
  }
  ops.value = computeOps();
}

// Leaving the page, another document, "atrás", reloading: asked first. A
// confirmed leave gives the work up, copy included; a reload keeps it.
useLeaveGuard(
  hasUnsavedChanges,
  () => t("amendment.composer.leave.confirm"),
  discardCopy,
);

// The editor's height below lg ----------------------------------------------------
// The text's box takes what the panel shows, less the chrome around it (the
// navbar, the hub's row of sections, about 3rem, the banner, the pill) and
// the bar at the foot (measured: it wraps, and grows with the notice about
// others' amendments), and leaves a strip of the panel of about 5rem above
// that bar, so the page still scrolls past the text (M-062). Never under
// 12rem: on a landscape phone the page scrolls instead.

const editFoot = useTemplateRef<HTMLElement>("editFoot");
const { height: editFootHeight } = useElementSize(editFoot, undefined, {
  box: "border-box",
});
const gridStyle = computed(() =>
  editFootHeight.value > 0
    ? { "--composer-foot": `${Math.round(editFootHeight.value)}px` }
    : undefined,
);

// The questions' own scroll (wide screens) ---------------------------------------

const questions = useTemplateRef<HTMLElement>("questions");
/** More of the questions lies below their box: the fade at its foot shows. */
const questionsBelow = ref(false);
function measureQuestions(): void {
  const box = questions.value;
  questionsBelow.value =
    !!box && box.scrollHeight - box.scrollTop - box.clientHeight > 1;
}
// The box and each question: a field that opens or grows changes the height.
useResizeObserver(
  () =>
    questions.value
      ? [
          questions.value,
          ...(questions.value.children as Iterable<HTMLElement>),
        ]
      : [],
  measureQuestions,
);

// Where the reader was -----------------------------------------------------------

const root = useTemplateRef<HTMLElement>("root");
const scroller = useTemplateRef<HTMLElement>("scroller");
/**
 * Room the editor's toolbar takes at the top of the text while it scrolls:
 * at least this, more where its buttons wrap to several rows (a phone).
 */
const TOOLBAR_ROOM = 72;

/** A new amendment opens where the reader was; a draft, at its first change. */
const startId =
  mode === "document"
    ? (props.startBlockId ??
      (props.draft
        ? composerStartBlockId(props.base, props.draft.ops, documentSeed)
        : null))
    : null;
let placed = false;

/**
 * Where a point of the reader's selection falls in the editor: the same
 * count of characters into the same block. Null when the block is not
 * there or holds less text than that.
 */
function editorPosition(instance: Editor, point: TextPoint): number | null {
  const block = instance.view.dom.querySelector<HTMLElement>(
    `[data-block-id="${CSS.escape(point.blockId)}"]`,
  );
  if (!block) return null;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let left = point.offset;
  let last: Text | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (left <= text.length) return instance.view.posAtDOM(text, left);
    left -= text.length;
    last = text;
  }
  // Past the end by what the reading view adds: the end of the block.
  return last && left === 0 ? instance.view.posAtDOM(last, last.length) : null;
}

/** The reader's selection as a range of the editor; null when it has none. */
function selectionRange(instance: Editor): { from: number; to: number } | null {
  const span = props.startSelection;
  if (!span) return null;
  try {
    const from = editorPosition(instance, span.start);
    const to = editorPosition(instance, span.end);
    return from !== null && to !== null && to > from ? { from, to } : null;
  } catch {
    return null;
  }
}

/**
 * Brings that block to the top of the editor, with the cursor in it, or
 * with the text the reader had selected there selected.
 */
function placeEditor(instance: Editor): void {
  const box = scroller.value;
  if (!startId || !box) return;
  const element = instance.view.dom.querySelector<HTMLElement>(
    `[data-block-id="${CSS.escape(startId)}"]`,
  );
  if (!element) return;
  // Typing on a phone opens the keyboard: there the text only scrolls, and
  // the focus stays on the heading (onMounted).
  if (isDesktop.value) {
    try {
      const position =
        selectionRange(instance) ?? instance.view.posAtDOM(element, 0);
      instance
        .chain()
        .setTextSelection(position)
        .focus(undefined, { scrollIntoView: false })
        .run();
    } catch {
      // The block takes no cursor (an image): scrolling to it is enough.
    }
  }
  box.scrollTop +=
    element.getBoundingClientRect().top -
    box.getBoundingClientRect().top -
    Math.max(TOOLBAR_ROOM, editorRef.value?.toolbarRoom?.() ?? 0);
}

watch(
  () => editorRef.value?.editor,
  (instance) => {
    if (!instance || placed || mode !== "document") return;
    placed = true;
    void nextTick(() => placeEditor(instance));
  },
  { flush: "post" },
);

onMounted(() => {
  openCopy();
  // The composer is as tall as the hub's scroll area: bring all of it in.
  root.value?.scrollIntoView({ block: isDesktop.value ? "nearest" : "start" });
  // The button that opened the composer is gone: the heading takes the
  // focus, so the keyboard and screen readers start here. On a wide screen
  // the editor takes it next, at the starting block (placeEditor).
  heading.value?.focus({ preventScroll: true });
});

const questionClass = "text-highlighted text-sm font-semibold";
</script>

<template>
  <!-- On large screens it takes the height the document page leaves under
       its header (flex-1 in that page), like the workspace it replaces: the
       page never scrolls besides it. Under 24rem of room it scrolls. -->
  <section
    ref="root"
    class="border-default flex flex-col gap-3 rounded-lg border p-3 sm:p-4 lg:min-h-96 lg:flex-1"
    :aria-labelledby="`${uid}-title`"
  >
    <header class="flex flex-wrap items-start gap-2">
      <div class="min-w-0 flex-1 basis-64">
        <h2
          :id="`${uid}-title`"
          ref="heading"
          tabindex="-1"
          class="text-highlighted text-lg font-semibold focus:outline-none"
        >
          {{ title }}
        </h2>
        <p class="text-muted text-sm">{{ intro }}</p>
      </div>
      <UButton
        icon="i-lucide-x"
        color="neutral"
        variant="outline"
        size="sm"
        :disabled="busy !== null"
        :label="t('amendment.composer.close')"
        @click="requestClose"
      />
    </header>

    <!-- Work this browser kept from an earlier visit: offered once. -->
    <AmendmentDraftCopyNotice
      v-if="copyOffer && !showSync"
      :saved-at="copyOffer.savedAt"
      @recover="recoverCopy"
      @discard="dismissCopy"
    />

    <!-- What the Secretaría asked to fix. -->
    <UAlert
      v-if="correctionNote"
      color="warning"
      variant="subtle"
      icon="i-lucide-message-square-warning"
      :title="t('amendment.composer.correctionTitle')"
    >
      <template #description>
        <span class="block whitespace-pre-line">{{ correctionNote }}</span>
      </template>
    </UAlert>

    <!-- The window is closed: said as soon as it opens, before any writing,
         and again before sending. -->
    <UAlert
      v-if="stage === 'edit' && lateOnSend"
      color="warning"
      variant="subtle"
      icon="i-lucide-clock-alert"
      :title="
        t(
          lateKept
            ? 'amendment.composer.lateKeptTitle'
            : 'amendment.composer.lateTitle',
        )
      "
      :description="
        t(
          lateKept
            ? 'amendment.composer.lateKeptWarning'
            : 'amendment.composer.lateWarning',
        )
      "
    />

    <UAlert
      v-if="cannotPresent"
      color="error"
      variant="subtle"
      icon="i-lucide-user-x"
      :title="t('amendment.composer.noMember')"
      :description="t('amendment.composer.noMemberDescription')"
    />

    <!-- The stored draft moved on: the author chooses, nothing is adopted silently. -->
    <UAlert
      v-if="showSync"
      :color="syncState === 'not_editable' ? 'error' : 'warning'"
      variant="subtle"
      :icon="
        syncState === 'not_editable' ? 'i-lucide-file-lock' : 'i-lucide-users'
      "
      role="alert"
      :title="t(`amendment.composer.sync.${syncState}.title`)"
      :description="syncDescription"
    >
      <template #actions>
        <div
          v-if="confirmingOverwrite"
          class="flex flex-wrap items-center gap-2"
          role="group"
          :aria-labelledby="overwriteQuestionId"
        >
          <span :id="overwriteQuestionId" class="text-sm">
            {{ t("amendment.composer.sync.overwriteConfirm") }}
          </span>
          <UButton
            ref="overwriteButton"
            color="error"
            size="sm"
            :loading="busy === 'save'"
            :disabled="busy !== null"
            :label="t('amendment.composer.sync.overwrite')"
            @click="overwrite"
          />
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            :disabled="busy !== null"
            :label="t('common.cancel')"
            @click="cancelOverwrite"
          />
        </div>
        <div v-else class="flex flex-wrap items-center gap-2">
          <UButton
            v-if="syncState === 'not_editable'"
            color="neutral"
            variant="outline"
            size="sm"
            :label="t('common.close')"
            @click="discardAndClose"
          />
          <template v-else>
            <UButton
              color="warning"
              size="sm"
              icon="i-lucide-refresh-ccw"
              :loading="reloading"
              :disabled="busy !== null || reloading"
              :label="t('document.authoring.loadRemote')"
              @click="loadRemote"
            />
            <UButton
              v-if="syncState === 'remote_newer'"
              ref="keepMineButton"
              color="neutral"
              variant="outline"
              size="sm"
              :disabled="busy !== null || reloading"
              :label="t('amendment.composer.sync.keepMine')"
              @click="askOverwrite"
            />
          </template>
        </div>
      </template>
    </UAlert>

    <!-- On a wide screen the text on the left; on the right the questions,
         with how much changes and "Revisar y enviar" under them. On a
         narrower one all of it in a column, and that last block a bar at
         the foot of the screen while the composer is on it. -->
    <div
      class="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,1fr)_18rem] lg:grid-rows-[minmax(0,1fr)_auto] lg:gap-y-0 xl:grid-cols-[minmax(0,1fr)_22rem]"
      :style="gridStyle"
    >
      <!-- Writing: kept mounted while reviewing, so the editor keeps its
           cursor and its undo history. -->
      <div
        v-show="stage === 'edit'"
        ref="scroller"
        class="min-h-0 min-w-0 overflow-y-auto p-0.5 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:h-full"
        :class="
          mode === 'document'
            ? 'max-lg:h-[calc(100dvh-var(--ui-header-height)-var(--shell-banner-height,0px)-var(--shell-breadcrumb-height,0px)-var(--shell-session-pill-room,0px)-var(--composer-foot,4rem)-8rem)] max-lg:min-h-48 max-lg:scroll-pb-16'
            : ''
        "
      >
        <!-- The whole text, edited in place -->
        <ClientOnly v-if="mode === 'document'">
          <ContentBlockEditor
            ref="editor"
            v-model="edited"
            amend
            outline
            :label="t('amendment.composer.editorLabel')"
            :placeholder="t('amendment.composer.editorPlaceholder')"
          />
          <template #fallback>
            <USkeleton aria-hidden="true" class="h-96 w-full" />
          </template>
        </ClientOnly>

        <div v-else class="flex flex-col gap-3">
          <!-- One word everywhere -->
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField :label="t('amendment.composer.find')" required>
              <UInput
                v-model="find"
                class="w-full"
                :maxlength="GLOBAL_REPLACE_MAX_LENGTH"
                autocomplete="off"
                :placeholder="t('amendment.composer.findPlaceholder')"
              />
            </UFormField>
            <UFormField :label="t('amendment.composer.replace')">
              <UInput
                v-model="replacement"
                class="w-full"
                :maxlength="GLOBAL_REPLACE_MAX_LENGTH"
                autocomplete="off"
                :placeholder="t('amendment.composer.replacePlaceholder')"
              />
            </UFormField>
          </div>
          <p class="text-sm" aria-live="polite">
            <template v-if="find.trim()">
              {{
                t(
                  "amendment.composer.occurrences",
                  { count: occurrences.count, blocks: occurrences.blocks },
                  occurrences.count,
                )
              }}
            </template>
            <span v-else class="text-muted">
              {{ t("amendment.composer.globalHint") }}
            </span>
          </p>
        </div>
      </div>

      <!-- Reviewing: the amendment as everybody else will see it -->
      <div
        v-if="stage === 'review'"
        class="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto p-0.5 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:h-full"
        :aria-labelledby="`${uid}-review`"
        role="region"
      >
        <div>
          <h3
            :id="`${uid}-review`"
            ref="reviewHeading"
            tabindex="-1"
            class="text-highlighted text-base font-semibold focus:outline-none"
          >
            {{ t("amendment.composer.review.title") }}
          </h3>
          <p class="text-muted text-sm">
            {{ t("amendment.composer.review.description") }}
          </p>
        </div>

        <UAlert
          v-if="lateKept"
          color="warning"
          variant="subtle"
          icon="i-lucide-clock-alert"
          :title="t('amendment.composer.lateKeptTitle')"
          :description="t('amendment.composer.lateKeptWarning')"
        />
        <UAlert
          v-else-if="lateOnSend"
          color="warning"
          variant="subtle"
          icon="i-lucide-clock-alert"
          :title="t('amendment.composer.lateTitle')"
          :description="t('amendment.composer.lateWarning')"
        />
        <p
          v-else-if="onTimeKept"
          class="text-muted flex items-start gap-1.5 text-sm"
        >
          <UIcon
            name="i-lucide-clock-check"
            class="mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          {{ t("amendment.composer.correctionOnTime") }}
        </p>

        <UAlert
          v-if="problems.length > 0"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          role="alert"
          :title="t('amendment.composer.review.problems')"
        >
          <template #description>
            <ul class="list-disc ps-5">
              <li v-for="problem in problems" :key="problem">{{ problem }}</li>
            </ul>
          </template>
        </UAlert>

        <dl
          class="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_minmax(0,1fr)]"
        >
          <dt class="text-muted">{{ t("amendment.composer.review.kind") }}</dt>
          <dd class="text-default">
            {{ kindLabel ?? t("amendment.composer.review.noKind") }}
          </dd>
          <dt class="text-muted">{{ t("amendment.composer.review.who") }}</dt>
          <dd class="text-default">
            {{ authorNames || t("amendment.composer.review.noWho") }}
          </dd>
        </dl>

        <div class="flex flex-col gap-2">
          <h4 class="text-highlighted text-sm font-semibold">
            {{ t("amendment.composer.review.changes") }}
          </h4>
          <div class="border-default rounded-md border p-3 sm:p-4">
            <ContentAmendmentDiff
              v-if="
                textIssues.length === 0 &&
                opReasons.length === 0 &&
                ops.length > 0
              "
              :id="`${uid}-preview`"
              :base="base"
              :ops="ops"
              :context="1"
            />
            <p v-else class="text-muted text-sm">
              {{
                t(`amendment.composer.issues.${textIssues[0] ?? "no_changes"}`)
              }}
            </p>
          </div>
        </div>

        <!-- Why, after what changes (as in the amendment's detail): a
             justification may run to several paragraphs. -->
        <div class="flex flex-col gap-2">
          <h4 class="text-highlighted text-sm font-semibold">
            {{ t("amendment.composer.review.why") }}
          </h4>
          <p v-if="justificationEmpty" class="text-muted text-sm">
            {{ t("amendment.composer.review.noWhy") }}
          </p>
          <p
            v-else
            class="text-default max-w-prose text-sm leading-relaxed break-words whitespace-pre-line"
          >
            {{ justification.trim() }}
          </p>
        </div>

        <div
          class="border-default bg-default sticky bottom-0 mt-auto flex flex-col gap-2 border-t pt-3"
        >
          <p class="text-muted flex items-start gap-1.5 text-xs">
            <UIcon
              name="i-lucide-shield-check"
              class="mt-px size-3.5 shrink-0"
              aria-hidden="true"
            />
            {{ t("amendment.composer.reviewNotice") }}
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <UButton
              icon="i-lucide-arrow-left"
              color="neutral"
              variant="ghost"
              :disabled="busy !== null"
              :label="t('amendment.composer.review.back')"
              @click="backToEdit"
            />
            <UButton
              class="ms-auto"
              icon="i-lucide-save"
              color="neutral"
              variant="outline"
              :loading="busy === 'save'"
              :disabled="busy !== null || blocked"
              :label="t('amendment.composer.saveDraft')"
              @click="saveDraft"
            />
            <UButton
              icon="i-lucide-send"
              :loading="busy === 'submit'"
              :disabled="busy !== null || blocked"
              :label="t('amendment.composer.submit')"
              @click="present"
            />
          </div>
        </div>
      </div>

      <!-- The three questions, always in view -->
      <aside
        class="border-default relative flex min-h-0 min-w-0 flex-col rounded-md border lg:col-start-2 lg:row-start-1 lg:h-full"
        :class="{ 'lg:rounded-b-none lg:border-b-0': stage === 'edit' }"
        :aria-label="t('amendment.composer.panelLabel')"
      >
        <div
          ref="questions"
          class="flex min-h-0 flex-1 flex-col gap-5 p-3 sm:p-4 lg:overflow-y-auto"
          @scroll.passive="measureQuestions"
        >
          <!-- 1. Content or form -->
          <div class="flex flex-col gap-1.5">
            <URadioGroup
              :model-value="kind ?? undefined"
              :items="kindItems"
              :legend="t('amendment.composer.kind.question')"
              :ui="{ legend: `${questionClass} mb-2` }"
              variant="card"
              size="sm"
              aria-required="true"
              @update:model-value="setKind"
            />
            <p
              v-if="attempted && kind === null"
              role="alert"
              class="text-error text-sm"
            >
              {{ t("amendment.composer.issues.kind_missing") }}
            </p>
          </div>

          <!-- 2. Who presents it -->
          <div class="flex flex-col gap-3">
            <!-- A moderator's account that presents nothing of its own must
                 pick the member. -->
            <UFormField
              v-if="canActOnBehalf && onBehalfRequired"
              :label="t('amendment.composer.onBehalf')"
              required
              :help="
                member
                  ? t('amendment.composer.onBehalfOnlyHint')
                  : t('amendment.composer.onBehalfHint')
              "
              :error="
                attempted && needsMember
                  ? t('amendment.composer.onBehalfRequired')
                  : undefined
              "
            >
              <USelectMenu
                v-model="onBehalfOfMemberId"
                :items="memberItems"
                value-key="value"
                :ui="MEMBER_MENU_UI"
                :filter-fields="MEMBER_MENU_FILTER_FIELDS"
                class="w-full"
                :loading="membersStatus === 'pending'"
                :placeholder="t('amendment.composer.onBehalfPlaceholder')"
                :aria-label="
                  selectMenuLabel(
                    t('amendment.composer.onBehalf'),
                    memberItems,
                    onBehalfOfMemberId,
                    t('amendment.composer.onBehalfPlaceholder'),
                  )
                "
                :search-input="
                  labelledSearch(t('amendment.composer.memberSearch'))
                "
                clear
              />
            </UFormField>

            <URadioGroup
              v-if="!editingOthers"
              :model-value="withOthers ? 'others' : 'solo'"
              :items="whoItems"
              :legend="t('amendment.composer.who.question')"
              :ui="{ legend: `${questionClass} mb-2` }"
              variant="card"
              size="sm"
              @update:model-value="setWho"
            />
            <p v-else :class="questionClass">
              {{ t("amendment.composer.who.question") }}
            </p>

            <UFormField
              v-if="editingOthers || withOthers"
              :label="
                editingOthers
                  ? t('amendment.detail.authors')
                  : t('amendment.composer.who.members')
              "
              :help="coAuthorsHelp"
            >
              <USelectMenu
                v-model="coAuthorIds"
                :items="coAuthorItems"
                value-key="value"
                :ui="MEMBER_MENU_UI"
                :filter-fields="MEMBER_MENU_FILTER_FIELDS"
                multiple
                class="w-full"
                :loading="membersStatus === 'pending'"
                :placeholder="t('amendment.composer.who.placeholder')"
                :aria-label="
                  selectMenuLabel(
                    editingOthers
                      ? t('amendment.detail.authors')
                      : t('amendment.composer.who.members'),
                    coAuthorItems,
                    coAuthorIds,
                    t('amendment.composer.who.placeholder'),
                  )
                "
                :search-input="
                  labelledSearch(t('amendment.composer.memberSearch'))
                "
              />
            </UFormField>

            <!-- Several members present it: one answers the transactionals. -->
            <div v-if="mainAuthor.required" ref="mainAuthorBox">
              <UFormField
                :label="t('amendment.composer.mainAuthor')"
                required
                :help="t('amendment.composer.mainAuthorHint')"
                :error="
                  attempted && mainAuthor.missing
                    ? t('amendment.composer.mainAuthorRequired')
                    : undefined
                "
              >
                <!-- The visible label is the field's; the legend names the group. -->
                <URadioGroup
                  v-model="mainAuthorId"
                  :items="mainAuthorItems"
                  :legend="t('amendment.composer.mainAuthor')"
                  :ui="{ legend: 'sr-only' }"
                  aria-required="true"
                  size="sm"
                />
              </UFormField>
            </div>

            <!-- The Mesa records an amendment dictated in the room. -->
            <template v-if="canActOnBehalf && !onBehalfRequired">
              <UButton
                v-if="!onBehalfOpen"
                color="neutral"
                variant="link"
                size="xs"
                class="self-start px-0"
                icon="i-lucide-user-round-pen"
                :label="t('amendment.composer.who.onBehalfToggle')"
                @click="onBehalfOpen = true"
              />
              <UFormField
                v-else
                size="sm"
                :label="t('amendment.composer.onBehalf')"
                :help="t('amendment.composer.onBehalfHint')"
              >
                <USelectMenu
                  v-model="onBehalfOfMemberId"
                  :items="memberItems"
                  value-key="value"
                  :ui="MEMBER_MENU_UI"
                  :filter-fields="MEMBER_MENU_FILTER_FIELDS"
                  size="sm"
                  class="w-full"
                  :loading="membersStatus === 'pending'"
                  :placeholder="t('amendment.composer.onBehalfPlaceholder')"
                  :aria-label="
                    selectMenuLabel(
                      t('amendment.composer.onBehalf'),
                      memberItems,
                      onBehalfOfMemberId,
                      t('amendment.composer.onBehalfPlaceholder'),
                    )
                  "
                  :search-input="
                    labelledSearch(t('amendment.composer.memberSearch'))
                  "
                  clear
                />
              </UFormField>
            </template>
          </div>

          <!-- 3. Why -->
          <UFormField :help="t('amendment.composer.why.optional')">
            <template #label>
              <span :class="questionClass">
                {{ t("amendment.composer.why.question") }}
              </span>
            </template>
            <UTextarea
              v-model="justification"
              :rows="4"
              autoresize
              :maxrows="12"
              class="content-font w-full"
              :maxlength="JUSTIFICATION_MAX_LENGTH"
              :placeholder="t('amendment.composer.justificationPlaceholder')"
            />
          </UFormField>
        </div>
        <!-- On a wide screen the questions scroll on their own: a fade at
             their foot says «¿Por qué?» or more is still below. -->
        <div
          v-show="questionsBelow"
          aria-hidden="true"
          class="pointer-events-none absolute inset-x-0 bottom-0 h-10 rounded-b-[inherit] bg-linear-to-t from-(--ui-bg) to-transparent max-lg:hidden"
        />
      </aside>

      <!-- 4. How much changes, and on to the review: under the questions
             on a wide screen; below it, a bar kept at the foot of the
             screen from the text down to here, so the way on is always in
             reach. The same block and button, never a second one. The count
             and the button share one row (the count wraps rather than push
             the button down); the note about others' amendments goes under
             them. -->
      <div
        v-if="stage === 'edit'"
        ref="editFoot"
        class="border-default bg-default -mx-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-t p-3 max-lg:sticky max-lg:bottom-0 max-lg:z-20 sm:-mx-4 sm:p-4 lg:col-start-2 lg:row-start-2 lg:mx-0 lg:rounded-b-md lg:border"
      >
        <p
          v-if="mode === 'document'"
          class="text-default flex min-w-0 flex-1 basis-24 items-center gap-1.5 text-sm font-medium"
          aria-live="polite"
        >
          <UIcon
            name="i-lucide-pencil-line"
            class="size-4 shrink-0"
            aria-hidden="true"
          />
          {{
            t(
              "amendment.composer.changed",
              { count: changedCount },
              changedCount,
            )
          }}
        </p>
        <UButton
          icon="i-lucide-list-checks"
          class="ms-auto shrink-0"
          :disabled="cannotPresent"
          :label="t('amendment.composer.review.action')"
          @click="openReview"
        />
        <!-- Others already amend these paragraphs: read them first. -->
        <UPopover
          v-if="sameParagraphs.length > 0"
          :content="{ align: 'end', side: 'top' }"
        >
          <UButton
            color="neutral"
            variant="link"
            size="sm"
            icon="i-lucide-layers"
            trailing-icon="i-lucide-chevron-up"
            class="basis-full justify-start p-0 text-start"
            :label="
              t(
                'amendment.composer.sameParagraphs.notice',
                { count: sameParagraphs.length },
                sameParagraphs.length,
              )
            "
            data-testid="composer-same-paragraphs"
          />
          <template #content>
            <div
              class="flex max-h-[60dvh] w-[28rem] max-w-[92vw] flex-col gap-4 overflow-y-auto p-4"
            >
              <p class="text-muted text-sm">
                {{ t("amendment.composer.sameParagraphs.hint") }}
              </p>
              <article
                v-for="item in sameParagraphs"
                :key="item.id"
                class="border-default flex flex-col gap-2 border-t pt-3"
              >
                <p class="flex flex-wrap items-center gap-1.5 text-sm">
                  <span class="text-highlighted font-semibold tabular-nums">
                    {{ labelOf ? labelOf(item.id) : (item.code ?? "") }}
                  </span>
                  <CommonMemberBadge
                    v-for="author in item.authors"
                    :key="author.id"
                    :member="author"
                  />
                </p>
                <ContentAmendmentDiff
                  :id="item.id"
                  :base="base"
                  :ops="item.ops"
                />
              </article>
            </div>
          </template>
        </UPopover>
      </div>
    </div>

    <!-- Leaving with changes that were not saved -->
    <UModal
      v-model:open="leaveOpen"
      :title="
        t(
          canSaveOnLeave
            ? 'amendment.composer.leave.titleSave'
            : 'amendment.composer.leave.title',
        )
      "
      :description="
        t(
          canSaveOnLeave
            ? 'amendment.composer.leave.descriptionSave'
            : 'amendment.composer.leave.description',
        )
      "
    >
      <template #footer>
        <div class="flex w-full flex-wrap justify-end gap-2">
          <UButton
            color="neutral"
            variant="ghost"
            :disabled="busy !== null"
            :label="t('amendment.composer.leave.discard')"
            @click="discardAndClose"
          />
          <UButton
            :color="canSaveOnLeave ? 'neutral' : 'primary'"
            :variant="canSaveOnLeave ? 'outline' : 'solid'"
            :disabled="busy !== null"
            :label="t('amendment.composer.leave.stay')"
            @click="leaveOpen = false"
          />
          <UButton
            v-if="canSaveOnLeave"
            icon="i-lucide-save"
            :loading="busy === 'save'"
            :disabled="busy !== null"
            :label="t('amendment.composer.leave.save')"
            @click="saveAndClose"
          />
        </div>
      </template>
    </UModal>
  </section>
</template>
