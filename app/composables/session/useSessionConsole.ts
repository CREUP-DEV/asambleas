import type { InjectionKey, MaybeRefOrGetter } from "vue";
import type { AmendmentDto, SpeakingTurnDto } from "~~/shared/types/api";
import type { LateDocumentDecision } from "~~/shared/constants/domain";
import type { Passage } from "~~/shared/utils/content/passages";
import SessionConfirmDialog from "~/components/session/ConfirmDialog.vue";
import {
  focusInClosingDialog,
  focusLost,
  type SessionDecisionPlace,
} from "./decisionFocus";
import {
  isSessionOpen,
  isSessionTransactable,
  openRoomAlternatives,
  sessionAssentPlan,
  type SessionAdmissionDecision,
} from "./sessionModel";
import {
  sessionAdmissionTarget,
  sessionApprovalBloc,
} from "./admissionProposal";
import { useConsoleData } from "./useConsoleData";
import { useConsoleRoom } from "./useConsoleRoom";
import { useConsoleProgress } from "./useConsoleProgress";
import { useConsoleQueue } from "./useConsoleQueue";
import { useConsoleFocus } from "./useConsoleFocus";
import { useConsoleLocalUpdates } from "./useConsoleLocalUpdates";
import { useConsoleOutcomes } from "./useConsoleOutcomes";
import { useConsoleVotes } from "./useConsoleVotes";
import { useConsoleAmendments } from "./useConsoleAmendments";
import { useConsoleLiveState } from "./useConsoleLiveState";
import { useConsoleSync } from "./useConsoleSync";
import type {
  SessionConfirmProps,
  SessionLapseDialog,
  SessionWordingDialog,
} from "./-sessionConsole";

export { SPEAKERS_VISIBLE_BUSY_KEY } from "./-sessionConsole";
export type {
  SessionAmendmentsDto,
  SessionConfirmProps,
  SessionCursor,
  SessionFinalVoteResult,
  SessionItemVoteResult,
  SessionLapseDialog,
  SessionWordingDialog,
  SettleOptions,
} from "./-sessionConsole";

/**
 * State and actions of the Mesa session console for one assembly: the
 * assembly, its agenda and live state, the document on screen and its
 * amendments, plus every mutation the Mesa can run. Live events refetch only
 * what changed. The page builds it and provides it to the session
 * components with `provideSessionConsole`; they read it with
 * `useSessionConsole()`.
 *
 * It composes the console's pieces (ARQ-13), each a `useConsole*` of this
 * folder: the reads (useConsoleData), the room (useConsoleRoom: speaking
 * turns, headcounts), how far the session has gone (useConsoleProgress),
 * the queue and what is under debate (useConsoleQueue), the shortcuts'
 * target (useConsoleFocus), what a mutation's answer writes
 * (useConsoleLocalUpdates), the outcomes (useConsoleOutcomes), the votes
 * (useConsoleVotes), the other amendment records (useConsoleAmendments),
 * the live state (useConsoleLiveState) and the live updates
 * (useConsoleSync). The open state of every console dialog stays here, so
 * `anyDialogOpen` sees them all.
 */
export function createSessionConsole(assemblyParam: MaybeRefOrGetter<string>) {
  const data = useConsoleData(assemblyParam);
  const room = useConsoleRoom(data);
  const progress = useConsoleProgress(data, room);
  const queueState = useConsoleQueue(data, progress);
  const focus = useConsoleFocus(data, queueState);
  const local = useConsoleLocalUpdates(data);

  const {
    toast,
    t,
    liveState,
    debate,
    documentId,
    amendments,
    byId,
    requireInSession,
  } = data;
  const { assentPlan, roomProposal, preview } = queueState;
  const { decisionPlaceOf, decisionFocusTarget } = focus;

  // Dialogs ---------------------------------------------------------------------

  const voteDialog = reactive({
    open: false,
    amendmentId: null as string | null,
    /** Where the vote was asked for (focusAfterVote). */
    place: "queue" as SessionDecisionPlace,
  });
  /**
   * What had the focus when the vote form opened: reka gives it back there
   * as the form closes.
   */
  let voteOpener: Element | null = null;
  const relationDialog = reactive({
    open: false,
    amendmentId: null as string | null,
  });
  const admissionDialog = reactive({
    open: false,
    ids: [] as string[],
    decision: "admitted" as SessionAdmissionDecision,
  });
  /**
   * Whether the assembly treats a late document (owner's decision of
   * 2026-12-16): the document and the decision the dialog opens on.
   */
  const lateDocumentDialog = reactive({
    open: false,
    documentId: null as string | null,
    decision: "treated" as LateDocumentDecision,
  });
  const composer = reactive({ open: false, sourceIds: [] as string[] });
  const finalVoteDialog = reactive({ open: false });
  const finalVoteAnnulDialog = reactive({ open: false });
  /**
   * Approval by assent of several amendments: those of `ids`, as
   * sessionAssentPlan plans them, from the accepted shortcut (`bloc`
   * false, prefilled with the accepted ones) or from a bloc the Mesa picked
   * or has on screen.
   */
  const assentDialog = reactive({
    open: false,
    ids: [] as string[],
    bloc: false,
    /** It approves the bloc on screen (roomBlocOpen), whatever opened it. */
    onScreen: false,
  });
  // The shortcut keeps its whole plan: the accepted ones held back say why.
  const assentDialogPlan = computed(() =>
    assentDialog.bloc
      ? sessionAssentPlan(amendments.value, assentDialog.ids)
      : assentPlan.value,
  );
  /**
   * The bloc the room has on screen for this document, still open, whatever
   * this console follows (one without control has no bloc in its own
   * `debate`): what the room was asked to approve.
   */
  const roomBlocOpen = computed<string[]>(() => {
    // Never a proposal on admission: admitted, its amendments are open, and
    // approving them is not what the room was asked (sessionApprovalBloc).
    return sessionApprovalBloc(liveState.value, documentId.value).filter(
      (id) => {
        const amendment = byId.value.get(id);
        return amendment !== undefined && isSessionOpen(amendment);
      },
    );
  });
  /**
   * Opens it on the accepted ones (the shortcut), or on a bloc. While a bloc
   * is on screen with amendments still open, every way in approves that one
   * (user's decision of 2026-11-20): in the 80.ª AGO a console approved its
   * own selection of 17 while the room read a bloc of 12 on screen.
   */
  function openAssent(ids?: string[]): void {
    // Alternatives on screen are decided by voting between them: approving
    // them all would approve both options (the server refuses it too).
    if (roomAlternatives.value) {
      toast.add({
        id: "session-assent-alternatives",
        title: t("session.alternatives.assentBlocked"),
        color: "warning",
        icon: "i-lucide-scale",
      });
      return;
    }
    const target = roomBlocOpen.value.length > 0 ? roomBlocOpen.value : ids;
    assentDialog.ids =
      target ?? assentPlan.value.ready.map((amendment) => amendment.id);
    assentDialog.bloc = target !== undefined;
    assentDialog.onScreen = roomBlocOpen.value.length > 0;
    assentDialog.open = true;
  }
  /**
   * The bloc on screen as alternatives to vote between, while it is this
   * document's and any of them is still open (openRoomAlternatives): each
   * option's amendments (user's decision of 2026-11-20).
   */
  const roomAlternatives = computed<string[][] | null>(() => {
    const state = liveState.value;
    if (!state || state.documentId !== documentId.value) return null;
    return openRoomAlternatives(state.amendmentBlocOptions, byId.value);
  });
  /**
   * The dialog of a vote on a bloc (user's decision of 2026-11-21): one
   * vote, every amendment approved or every one rejected.
   */
  const blocVoteDialog = reactive({ open: false, ids: [] as string[] });
  /**
   * Opens it on the bloc chosen; while a bloc is on screen, on that one,
   * as approving by assent does (roomBlocOpen). Never on alternatives on
   * screen: those are voted between.
   */
  function openBlocVote(ids: string[]): void {
    if (!requireInSession()) return;
    if (roomAlternatives.value) {
      toast.add({
        id: "session-bloc-vote-alternatives",
        title: t("session.alternatives.assentBlocked"),
        color: "warning",
        icon: "i-lucide-scale",
      });
      return;
    }
    const target = roomBlocOpen.value.length > 0 ? roomBlocOpen.value : ids;
    blocVoteDialog.ids = target.filter((id) => {
      const amendment = byId.value.get(id);
      return amendment !== undefined && isSessionOpen(amendment);
    });
    blocVoteDialog.open = true;
  }
  /** The dialog of a vote between alternatives, on the amendments chosen. */
  const alternativesDialog = reactive({
    open: false,
    ids: [] as string[],
    /** The options it starts with: those on screen, if any. */
    options: null as string[][] | null,
  });
  /**
   * Opens it on the bloc chosen; while alternatives are on screen, on
   * those, split as they are.
   */
  function openAlternatives(ids: string[]): void {
    if (!requireInSession()) return;
    const onScreen = roomAlternatives.value;
    alternativesDialog.ids = onScreen ? onScreen.flat() : [...ids];
    alternativesDialog.options = onScreen
      ? onScreen.map((option) => [...option])
      : null;
    alternativesDialog.open = true;
  }
  const lapseDialog = reactive<SessionLapseDialog>({
    open: false,
    targetId: null,
    cause: "approved",
    lapse: [],
  });
  const wordingDialog = reactive<SessionWordingDialog>({
    open: false,
    passageKey: null,
    editing: false,
  });
  // The amendment just approved whose passage the Mesa words once the lapse
  // dialog, if any, is closed.
  const wordingAfterLapse = ref<string | null>(null);
  // Kept here, like every dialog, so anyDialogOpen pauses the shortcuts
  // while a name is being corrected (focus may be on a button, not a field).
  const speakerRenameDialog = reactive({
    open: false,
    turn: null as SpeakingTurnDto | null,
  });
  // The headcount form too: its checkboxes and close button are buttons,
  // which defineShortcuts does not skip.
  const headcountDialog = reactive({ open: false });
  /** The grid that writes down who asks for the floor. */
  const speakerAddDialog = reactive({ open: false });
  /**
   * The Mesa's pointer on the document on screen, shared by the document
   * preview (which draws and sends) and the bar stuck on top of the debate
   * column (which offers the controls while the preview scrolls by):
   * `available` while the preview shows the live document in session,
   * `clears` counts «Borrar trazos». On a text document (`text`) the Mesa
   * draws or selects words (`mode`), which the projection highlights.
   */
  const pointerTools = reactive({
    available: false,
    text: false,
    on: false,
    mode: "draw" as "draw" | "select",
    pinned: false,
    clears: 0,
  });
  /**
   * Counts the documents this console put in debate: the debate column
   * then scrolls to the document's start, the card folded into the bar on
   * top (user's decision of 2026-11-19; SessionAmendmentQueue).
   */
  const documentScrolls = ref(0);
  /** The vote on an agenda item, for the item it was opened on. */
  const itemVoteDialog = reactive({
    open: false,
    agendaItemId: null as string | null,
  });

  // The document follows the live state, which another Mesa member can move.
  // A document-level dialog left open would then record or annul the final
  // vote of a document the Mesa did not open it for.
  watch(documentId, () => {
    finalVoteDialog.open = false;
    finalVoteAnnulDialog.open = false;
    // Its amendments are the previous document's (a vote's count on the
    // projection ends with its form).
    assentDialog.open = false;
    voteDialog.open = false;
    alternativesDialog.open = false;
  });
  // Likewise the item vote: once the debate moves to another item (from
  // any Mesa device), it must not record a vote on the one the room left.
  watch(
    () => debate.value?.agendaItemId ?? null,
    (id) => {
      if (itemVoteDialog.open && id !== itemVoteDialog.agendaItemId) {
        itemVoteDialog.open = false;
      }
    },
  );

  /** A confirmation (SessionConfirmDialog) is on screen. */
  const confirmOpen = ref(false);
  const overlay = useOverlay();
  /** A confirmation asked from a menu item gives the focus back to its «Más». */
  const confirmFocus = useMenuDialogFocus();

  /**
   * Asks a yes-or-no question in a modal and resolves with the answer. One
   * at a time: a second request while one is open answers no.
   */
  async function confirm(props: SessionConfirmProps): Promise<boolean> {
    if (confirmOpen.value) return false;
    confirmOpen.value = true;
    confirmFocus.remember();
    try {
      const modal = overlay.create(SessionConfirmDialog, {
        destroyOnClose: true,
      });
      return (
        (await modal.open({ ...props, content: confirmFocus.content })) === true
      );
    } finally {
      confirmOpen.value = false;
    }
  }

  const anyDialogOpen = computed(
    () =>
      confirmOpen.value ||
      voteDialog.open ||
      relationDialog.open ||
      admissionDialog.open ||
      lateDocumentDialog.open ||
      composer.open ||
      finalVoteDialog.open ||
      finalVoteAnnulDialog.open ||
      assentDialog.open ||
      alternativesDialog.open ||
      blocVoteDialog.open ||
      lapseDialog.open ||
      wordingDialog.open ||
      speakerRenameDialog.open ||
      speakerAddDialog.open ||
      headcountDialog.open ||
      itemVoteDialog.open,
  );

  /** How long to wait for a closing confirmation to give the focus back. */
  const CLOSING_DIALOG_FRAMES = 30;

  /**
   * After a decision taken here, gives the focus back to where it was taken
   * when the decision lost it (ACC-4): the next step of «Ahora en debate» or
   * its title, or the amendment's row. Never scrolls (the debate column is
   * the one scroll the projection follows), and never when a dialog opens
   * next (the lapse offer, the passage's wording).
   */
  function focusAfterDecision(id: string, place: SessionDecisionPlace): void {
    if (!import.meta.client) return;
    let frames = 0;
    const check = (): void => {
      if (anyDialogOpen.value || wordingAfterLapse.value === id) return;
      const active = window.document.activeElement;
      if (focusInClosingDialog(active) && frames++ < CLOSING_DIALOG_FRAMES) {
        requestAnimationFrame(check);
        return;
      }
      if (!focusLost(active, window.document.body)) return;
      decisionFocusTarget(place, id)?.focus({ preventScroll: true });
    };
    void nextTick(check);
  }

  /**
   * As the vote form closes after recording its vote (its
   * onCloseAutoFocus): reka would give the focus back to the button that
   * opened it, which the decision took away or disabled; then it goes where
   * the vote was asked for. Otherwise the dialog does as usual.
   */
  function focusAfterVote(event: Event, id: string): void {
    const opener = voteOpener;
    voteOpener = null;
    if (
      !import.meta.client ||
      anyDialogOpen.value ||
      wordingAfterLapse.value === id
    ) {
      return;
    }
    if (!focusLost(opener, window.document.body)) return;
    const target = decisionFocusTarget(voteDialog.place, id);
    if (!target) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
  }

  function openVote(
    amendment: AmendmentDto,
    place: SessionDecisionPlace = decisionPlaceOf(amendment.id),
  ): void {
    if (!requireInSession()) return;
    voteDialog.place = place;
    voteOpener = import.meta.client ? window.document.activeElement : null;
    voteDialog.amendmentId = amendment.id;
    voteDialog.open = true;
  }

  /**
   * The dialogs a card's or «Ahora en debate»'s «Más» opens (relate,
   * declare inadmissible, the transactional, an item's vote) give the focus
   * back to that «Más» as they close, or to the amendment's card when the
   * button left with it (E-026, ACC-4): bound as each one's `content`.
   */
  const menuFocus = useMenuDialogFocus();
  const menuDialogContent = menuFocus.content;
  const cardOf = (id: string | undefined) => () =>
    import.meta.client && id
      ? window.document.getElementById(`session-amendment-${id}`)
      : null;

  /** Opens the vote on an agenda item (the one in debate). */
  function openItemVote(itemId: string): void {
    if (!requireInSession()) return;
    menuFocus.remember();
    itemVoteDialog.agendaItemId = itemId;
    itemVoteDialog.open = true;
  }

  function openRelation(amendment: AmendmentDto): void {
    menuFocus.remember(cardOf(amendment.id));
    relationDialog.amendmentId = amendment.id;
    relationDialog.open = true;
  }

  /**
   * Opens the admission dialog: `ids` are preselected, and are listed even
   * when they are not pending admission (an on-time amendment to declare
   * inadmissible, an inadmissible one to re-admit).
   */
  function openAdmission(
    ids: string[],
    decision: SessionAdmissionDecision,
  ): void {
    // A proposal on admission the room has on screen (whatever this console
    // follows) is what the dialog decides when opened on any of it.
    const target = sessionAdmissionTarget(
      ids,
      decision,
      roomProposal.value,
      byId.value,
    );
    menuFocus.remember(cardOf(ids[0]));
    admissionDialog.ids = target.ids;
    admissionDialog.decision = target.decision;
    admissionDialog.open = true;
  }

  /** Opens the decision on treating a late document, on `decision`. */
  function openLateDocument(
    documentId: string,
    decision: LateDocumentDecision,
  ): void {
    if (!requireInSession()) return;
    menuFocus.remember();
    lateDocumentDialog.documentId = documentId;
    lateDocumentDialog.decision = decision;
    lateDocumentDialog.open = true;
  }

  /** Opens the transactional composer over the sources it can take. */
  function openComposer(sourceIds: string[]): void {
    // The Mesa's transactional is presented in the room.
    if (!requireInSession()) return;
    menuFocus.remember(cardOf(sourceIds[0]));
    composer.sourceIds = sourceIds.filter((id) => {
      const amendment = byId.value.get(id);
      return amendment ? isSessionTransactable(amendment) : false;
    });
    composer.open = true;
  }

  /** Opens the dialog that corrects the person's name of a speaking turn. */
  function openSpeakerRename(turn: SpeakingTurnDto): void {
    speakerRenameDialog.turn = turn;
    speakerRenameDialog.open = true;
  }

  /** Opens the wording dialog on a passage of the consolidated text. */
  function openWording(passage: Passage, editing = false): void {
    wordingDialog.passageKey = passage.key;
    // What the engine settled on its own (a deletion that wins, a merge)
    // opens to be read first; a passage to word opens in the editor.
    wordingDialog.editing =
      editing ||
      (passage.status !== "automatic" && passage.status !== "merged");
    wordingDialog.open = true;
  }

  // After an approval, once the lapse dialog is out of the way, the passage
  // the amendment joined.
  watch(
    [wordingAfterLapse, () => lapseDialog.open, preview],
    ([id, lapseOpen]) => {
      if (!id || lapseOpen || wordingDialog.open) return;
      const passage = preview.value.passages.find((item) =>
        item.amendmentIds.includes(id),
      );
      if (!passage) return;
      wordingAfterLapse.value = null;
      if (passage.status !== "worded") openWording(passage);
    },
  );

  // Mutations ---------------------------------------------------------------------

  const outcomes = useConsoleOutcomes(data, room, focus, local, {
    confirm,
    voteDialog,
    lapseDialog,
    wordingAfterLapse,
    focusAfterDecision,
  });
  const votes = useConsoleVotes(
    data,
    room,
    progress,
    queueState,
    local,
    outcomes,
    confirm,
  );
  const amendmentActions = useConsoleAmendments(
    data,
    room,
    focus,
    local,
    outcomes,
    openAdmission,
  );
  const liveStateActions = useConsoleLiveState(
    data,
    progress,
    queueState,
    focus,
    amendmentActions,
    { confirm, documentScrolls },
  );
  const sync = useConsoleSync(data, room, progress, liveStateActions);

  return {
    // data
    param: data.param,
    assembly: data.assembly,
    assemblyPending: data.assemblyPending,
    settings: data.settings,
    canModerate: data.canModerate,
    inSession: data.inSession,
    requireInSession,
    agenda: data.agenda,
    agendaStatus: data.agendaStatus,
    agendaError: data.agendaError,
    agendaRows: data.agendaRows,
    liveState,
    /** What the console works on: the projection with control, else its own. */
    debate,
    inControl: data.inControl,
    control: data.control,
    awayFromScreen: data.awayFromScreen,
    followScreen: data.followScreen,
    takeControl: data.takeControl,
    liveStatus: data.liveStatus,
    documentId,
    document: data.document,
    documentStatus: data.documentStatus,
    documentError: data.documentError,
    amendmentsDto: data.amendmentsDto,
    amendmentsStatus: data.amendmentsStatus,
    amendmentsError: data.amendmentsError,
    amendments,
    relations: data.relations,
    wordings: data.wordings,
    pendingPassages: queueState.pendingPassages,
    impactOf: queueState.impactOf,
    byId,
    base: data.base,
    incorporatesAccepted: data.incorporatesAccepted,
    label: data.label,
    stageOf: data.stageOf,
    // derived
    hideDecided: queueState.hideDecided,
    queue: queueState.queue,
    queueOrder: queueState.queueOrder,
    queueCounts: queueState.queueCounts,
    isVisible: queueState.isVisible,
    finalVoteBlockers: queueState.finalVoteBlockers,
    preview,
    assentPlan,
    blocMode: queueState.blocMode,
    blocSelected: queueState.blocSelected,
    blocOrder: queueState.blocOrder,
    toggleBloc: queueState.toggleBloc,
    selectAcceptedBloc: queueState.selectAcceptedBloc,
    clearBlocSelection: queueState.clearBlocSelection,
    cancelBloc: queueState.cancelBloc,
    blocOnScreen: queueState.blocOnScreen,
    proposalOnScreen: queueState.proposalOnScreen,
    roomProposal,
    projectBloc: liveStateActions.projectBloc,
    unprojectBloc: liveStateActions.unprojectBloc,
    finalVoteReasons: queueState.finalVoteReasons,
    focusedId: focus.focusedId,
    focused: focus.focused,
    moveFocus: focus.moveFocus,
    // under debate
    showingLiveDocument: queueState.showingLiveDocument,
    debatedAmendment: queueState.debatedAmendment,
    nextAmendment: queueState.nextAmendment,
    nextAgendaTarget: queueState.nextAgendaTarget,
    itemGoneThrough: progress.itemGoneThrough,
    followLive: queueState.followLive,
    // live
    connected: sync.connected,
    polling: sync.polling,
    connection: sync.connection,
    readsStale: sync.readsStale,
    retryReads: sync.retryReads,
    retryingReads: sync.retryingReads,
    refreshAll: sync.refreshAll,
    refreshAmendments: data.refreshAmendments,
    refreshDocument: data.refreshDocument,
    busy: data.busy,
    // live state
    setLive: liveStateActions.setLive,
    debateAgendaItem: liveStateActions.debateAgendaItem,
    debateDocument: liveStateActions.debateDocument,
    debateAmendment: liveStateActions.debateAmendment,
    requestDebate: liveStateActions.requestDebate,
    clearDebatedAmendment: liveStateActions.clearDebatedAmendment,
    clearDebatedDocument: liveStateActions.clearDebatedDocument,
    clearDebate: liveStateActions.clearDebate,
    debateNext: liveStateActions.debateNext,
    debateAgendaTarget: liveStateActions.debateAgendaTarget,
    setMessage: liveStateActions.setMessage,
    setRecess: liveStateActions.setRecess,
    setSpeakingLimit: liveStateActions.setSpeakingLimit,
    pushTally: liveStateActions.pushTally,
    setSpeakersVisible: liveStateActions.setSpeakersVisible,
    // speaking turns
    speakers: room.speakers,
    headcounts: room.headcounts,
    voteHeadcount: room.voteHeadcount,
    // agenda item votes
    itemVotes: progress.itemVotes,
    itemVotesReady: progress.itemVotesReady,
    refreshItemVotes: progress.refreshItemVotes,
    // how far the session has gone
    projectedDocumentIds: progress.projectedDocumentIds,
    treatedItemIds: progress.treatedItemIds,
    itemTreatment: progress.itemTreatment,
    itemMarkAction: progress.itemMarkAction,
    setItemTreated: progress.setItemTreated,
    documentProgress: progress.documentProgress,
    // dialogs
    voteDialog,
    relationDialog,
    admissionDialog,
    lateDocumentDialog,
    composer,
    finalVoteDialog,
    finalVoteAnnulDialog,
    assentDialog,
    roomAlternatives,
    blocVoteDialog,
    openBlocVote,
    voteBloc: votes.voteBloc,
    alternativesDialog,
    openAlternatives,
    projectAlternatives: liveStateActions.projectAlternatives,
    voteAlternatives: votes.voteAlternatives,
    assentDialogPlan,
    openAssent,
    lapseDialog,
    wordingDialog,
    openWording,
    setWording: outcomes.setWording,
    removeWording: outcomes.removeWording,
    speakerRenameDialog,
    headcountDialog,
    speakerAddDialog,
    pointerTools,
    documentScrolls,
    itemVoteDialog,
    anyDialogOpen,
    confirm,
    menuDialogContent,
    focusAfterVote,
    transactionalsOver: data.transactionalsOver,
    openVote,
    openRelation,
    openAdmission,
    openLateDocument,
    openComposer,
    openSpeakerRename,
    openItemVote,
    // mutations
    approve: outcomes.approve,
    vote: outcomes.vote,
    withdraw: outcomes.withdraw,
    withdrawSubmission: outcomes.withdrawSubmission,
    lapse: outcomes.lapse,
    reopen: outcomes.reopen,
    lapseMany: outcomes.lapseMany,
    bulkAssent: outcomes.bulkAssent,
    decideAdmission: amendmentActions.decideAdmission,
    validateAmendments: amendmentActions.validateAmendments,
    publishAmendments: amendmentActions.publishAmendments,
    createRelation: amendmentActions.createRelation,
    deleteRelation: amendmentActions.deleteRelation,
    createTransactional: amendmentActions.createTransactional,
    recordAcceptance: amendmentActions.recordAcceptance,
    setPosition: amendmentActions.setPosition,
    finalVote: votes.finalVote,
    annulFinalVote: votes.annulFinalVote,
    withdrawDocument: votes.withdrawDocument,
    decideLateDocument: votes.decideLateDocument,
    recordItemVote: votes.recordItemVote,
    voidItemVote: votes.voidItemVote,
    setVoteUnanimity: votes.setVoteUnanimity,
  };
}

export type SessionConsole = ReturnType<typeof createSessionConsole>;

const SESSION_CONSOLE_KEY: InjectionKey<SessionConsole> =
  Symbol("session-console");

/**
 * Builds the console for the session page and makes it available to every
 * session component below it; returns it for the page itself.
 */
export function provideSessionConsole(
  assemblyParam: MaybeRefOrGetter<string>,
): SessionConsole {
  const session = createSessionConsole(assemblyParam);
  provide(SESSION_CONSOLE_KEY, session);
  return session;
}

/**
 * The console when the component is inside the session page, else null:
 * a form shared with other pages (the vote fields) adds what only the
 * console does, such as counting a secret vote live.
 */
export function useOptionalSessionConsole(): SessionConsole | null {
  return inject(SESSION_CONSOLE_KEY, null);
}

/** The console provided by the session page (provideSessionConsole). */
export function useSessionConsole(): SessionConsole {
  const state = inject(SESSION_CONSOLE_KEY, null);
  if (!state) {
    throw new Error("useSessionConsole() needs provideSessionConsole()");
  }
  return state;
}
