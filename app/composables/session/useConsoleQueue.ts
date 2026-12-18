import type { AmendmentDto } from "~~/shared/types/api";
import type { ApprovalImpact } from "~~/shared/utils/content/passages";
import {
  buildSessionQueue,
  isSessionBlocCandidate,
  sessionApprovalImpact,
  sessionAssentPlan,
  sessionBlocToggle,
  sessionFinalVoteBlockers,
  sessionFinalVoteReasons,
  sessionItemVotePlan,
  sessionNextAgendaTarget,
  sessionNextAmendmentId,
  sessionPreviewMemo,
  sessionQueueCounts,
  sessionQueueOrder,
  type SessionAgendaFlow,
} from "./sessionModel";
import {
  sessionAdmissionProposal,
  sessionApprovalBloc,
  type SessionAdmissionProposal,
} from "./admissionProposal";
import { awaitsLateDecision } from "~~/shared/utils/lateDocument";
import type { ConsoleData } from "./useConsoleData";
import type { ConsoleProgress } from "./useConsoleProgress";

/**
 * The Mesa console's queue (part of useSessionConsole, ARQ-13): the
 * document's amendments in order, the consolidated preview, the bloc the
 * Mesa ticks, the proposals on screen, what the final vote waits for, and
 * what is under debate and comes next.
 */
export function useConsoleQueue(data: ConsoleData, progress: ConsoleProgress) {
  const {
    assembly,
    liveState,
    debate,
    documentId,
    document,
    amendmentsDto,
    amendments,
    wordings,
    byId,
    base,
    agenda,
    agendaRows,
    stageOf,
  } = data;
  const { itemVotes, itemGoneThrough } = progress;

  // Queue ---------------------------------------------------------------------

  const hideDecided = ref(false);
  // Grouped by the main presenter's answers as the Mesa reads them
  // (accepted, rejected, the rest), public or not yet (user's decision of
  // 2026-11-19).
  const queue = computed(() =>
    buildSessionQueue(amendments.value, { byAnswer: true }),
  );
  const isVisible = (amendment: AmendmentDto) =>
    !hideDecided.value || amendment.status === "submitted";
  const queueOrder = computed(() => sessionQueueOrder(queue.value, isVisible));
  const queueCounts = computed(() => sessionQueueCounts(amendments.value));
  // What the final vote still waits for, split by who has to act: the Mesa,
  // the assembly (late ones), the main authors of a transactional drafted
  // in the room, or the Secretaría (validated, not published); and what it
  // lapses (never validated; user's decision of 2026-12-09).
  const finalVoteBlockers = computed(() =>
    sessionFinalVoteBlockers(amendments.value),
  );
  // Worked out again only when the approved text can have changed (MES-5).
  const previewOf = sessionPreviewMemo();
  const preview = computed(() =>
    previewOf(
      base.value,
      document.value?.baseVersion?.id ?? null,
      amendments.value,
      wordings.value,
    ),
  );
  /** Passages the Mesa still has to word before the final vote. */
  const pendingPassages = computed(() =>
    preview.value.passages.filter((passage) => passage.status === "pending"),
  );
  /**
   * What approving an undecided amendment does to the approved text, for the
   * notice before deciding it (sessionApprovalImpact).
   */
  function impactOf(amendment: AmendmentDto): ApprovalImpact | null {
    return sessionApprovalImpact(
      base.value,
      amendments.value,
      amendment,
      wordings.value,
    );
  }
  const assentPlan = computed(() => sessionAssentPlan(amendments.value));

  // Bloc (user's decision of 2026-11-19) ---------------------------------------

  /**
   * «Seleccionar para bloque»: the Mesa ticks, in the main queue, the
   * amendments it proposes to approve together (isSessionBlocCandidate,
   * accepted or not), puts them on screen as a bloc and approves them by
   * assent. Local to this console, and gone when it shows another document.
   */
  const blocMode = ref(false);
  const blocSelection = ref<string[]>([]);
  /** The row last clicked, where a shift-click range starts. */
  const blocAnchor = ref<string | null>(null);
  /**
   * The rows that can be ticked, in the order the queue lists them: those
   * of the main list only, never of a group that changes the same passage
   * (debated one by one) nor late ones (user's decision of 2026-11-19).
   */
  const blocOrder = computed(() =>
    queue.value.entries
      // Never a global replacement that shares a passage with another, nor
      // that other (sharesPassage): a group's rows are not offered either.
      .map((entry) =>
        entry.type === "amendment" && !entry.sharesPassage
          ? entry.amendment
          : null,
      )
      .filter(
        (amendment): amendment is AmendmentDto =>
          amendment !== null &&
          isVisible(amendment) &&
          isSessionBlocCandidate(amendment) &&
          // A transactional that can no longer go ahead is only withdrawn.
          stageOf(amendment) !== "superseded",
      )
      .map((amendment) => amendment.id),
  );
  /** The selection, without what was decided since (from any console). */
  const blocSelected = computed(() => {
    const ids = new Set(blocSelection.value);
    return blocOrder.value.filter((id) => ids.has(id));
  });
  watch(documentId, () => {
    blocMode.value = false;
    blocSelection.value = [];
    blocAnchor.value = null;
  });
  /** Ticks or unticks a row; with shift, the range from the last one. */
  function toggleBloc(id: string, range = false): void {
    blocSelection.value = sessionBlocToggle(
      blocSelected.value,
      blocOrder.value,
      id,
      { anchor: blocAnchor.value, range },
    );
    blocAnchor.value = id;
  }
  /** «Las aceptadas»: what the accepted shortcut would approve. */
  function selectAcceptedBloc(): void {
    blocSelection.value = assentPlan.value.ready.map(
      (amendment) => amendment.id,
    );
    blocAnchor.value = null;
  }
  function clearBlocSelection(): void {
    blocSelection.value = [];
    blocAnchor.value = null;
  }
  function cancelBloc(): void {
    clearBlocSelection();
    blocMode.value = false;
  }
  /**
   * The bloc on screen proposed for approval, for the document the console
   * shows; empty without one, while this console looks at another document,
   * or for a proposal on admission (sessionApprovalBloc).
   */
  const blocOnScreen = computed<string[]>(() =>
    sessionApprovalBloc(debate.value, documentId.value),
  );
  /**
   * A proposal to admit late amendments or not on screen, for the document
   * the console shows (user's decision of 2026-11-21); null otherwise.
   */
  const proposalOnScreen = computed<SessionAdmissionProposal | null>(() =>
    sessionAdmissionProposal(debate.value, documentId.value),
  );
  /**
   * The proposal on admission the room has on screen for this document,
   * whatever this console follows: what the admission dialog decides.
   */
  const roomProposal = computed<SessionAdmissionProposal | null>(() =>
    sessionAdmissionProposal(liveState.value, documentId.value),
  );
  /** The document's summary in the agenda: whether it came in late. */
  const documentSummary = computed(() =>
    agenda.value?.documents.find((item) => item.id === documentId.value),
  );
  /** Why the final vote cannot be recorded yet (empty when it can). */
  const finalVoteReasons = computed(() =>
    sessionFinalVoteReasons({
      document: document.value ?? null,
      amendmentsLoaded: Boolean(amendmentsDto.value),
      blockers: finalVoteBlockers.value,
      // A late document waits for the assembly's decision to treat it,
      // and one it decided not to treat is not voted (its summary).
      lateDecision: documentSummary.value?.lateDecision ?? null,
      lateUndecided: documentSummary.value
        ? awaitsLateDecision(documentSummary.value)
        : false,
      // Passages still to word no longer hold the vote back: the final
      // vote may leave them pending conciliation (user's decisions of
      // 2026-11-21); the console offers their wording beside it.
    }),
  );

  // What is under debate ----------------------------------------------------------

  /**
   * The console shows the document in debate unless a Mesa member picked
   * another one in the agenda to look at: then what is debated may not be
   * in the loaded list.
   */
  const showingLiveDocument = computed(
    () =>
      !debate.value?.documentId || debate.value.documentId === documentId.value,
  );
  /** The amendment under debate, when the console has it loaded. */
  const debatedAmendment = computed<AmendmentDto | null>(() => {
    const id = debate.value?.amendmentId;
    if (!id || !showingLiveDocument.value) return null;
    return byId.value.get(id) ?? null;
  });
  /** What "Siguiente" debates: the next amendment the Mesa can decide. */
  const nextAmendment = computed<AmendmentDto | null>(() => {
    if (!showingLiveDocument.value || !debate.value?.documentId) {
      return null;
    }
    const id = sessionNextAmendmentId(
      queue.value,
      debate.value.amendmentId ?? null,
    );
    return id ? (byId.value.get(id) ?? null) : null;
  });
  /**
   * How the agenda is gone through around an item voted as a whole: its
   * own vote (pending or recorded) and the items gone through (treated, or
   * with a document that has been on screen), read when the next item is
   * worked out (sessionNextAgendaTarget).
   */
  const agendaFlow: SessionAgendaFlow = {
    vote: (row) => {
      if (!row.item.voted) return null;
      const plan = sessionItemVotePlan(
        row,
        itemVotes.value,
        assembly.value?.status,
      );
      if (!plan.takesVote) return null;
      return plan.vote ? "recorded" : "pending";
    },
    goneThrough: (row) => itemGoneThrough(row),
  };
  /**
   * The agenda item after the one in debate, with its only document; after
   * the sub-items of an item voted as a whole, back to it to vote it.
   */
  const nextAgendaTarget = computed(() =>
    sessionNextAgendaTarget(
      agendaRows.value,
      debate.value?.agendaItemId ?? null,
      agendaFlow,
    ),
  );

  /** Goes back to the document under debate after looking at another one. */
  function followLive(): void {
    const id = debate.value?.documentId;
    if (id) documentId.value = id;
  }

  return {
    hideDecided,
    queue,
    isVisible,
    queueOrder,
    queueCounts,
    finalVoteBlockers,
    preview,
    pendingPassages,
    impactOf,
    assentPlan,
    blocMode,
    blocOrder,
    blocSelected,
    toggleBloc,
    selectAcceptedBloc,
    clearBlocSelection,
    cancelBloc,
    blocOnScreen,
    proposalOnScreen,
    roomProposal,
    finalVoteReasons,
    showingLiveDocument,
    debatedAmendment,
    nextAmendment,
    nextAgendaTarget,
    followLive,
  };
}

export type ConsoleQueue = ReturnType<typeof useConsoleQueue>;
