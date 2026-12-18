import type { ElectionInput } from "~~/shared/utils/election";
import type {
  AlternativesVoteBody,
  AlternativesVoteDto,
  BlocVoteBody,
  BlocVoteDto,
  DocumentDto,
  FinalVoteVoidBody,
  FinalVoteBody,
  FinalVoteResultDto,
  ItemVoteBody,
  ItemVoteResultDto,
  LateDocumentDecisionBody,
  LateDocumentDecisionDto,
  VoteDto,
  VoteInput,
  VoteUnanimityBody,
  VoteVoidBody,
} from "~~/shared/types/api";
import type { ConsolidationConflict } from "~~/shared/types/content";
import type { Passage } from "~~/shared/utils/content/passages";
import type {
  AlternativesTieResolution,
  AlternativesWinnerOutcome,
} from "~~/shared/utils/alternativesVote";
import type { VoteBallotInput } from "~~/shared/utils/rollCall";
import {
  ITEM_HAS_VOTED_DOCUMENTS_REASON,
  ITEM_VOTE_CHANGED_REASON,
} from "~~/shared/constants/errorReasons";
import { errorPayload } from "../api/useApi";
import { useAlternativesVoteText } from "../vote/useAlternativesVoteText";
import {
  isVoteTie,
  sessionCleanVote,
  sessionErrorData,
  sessionFinalVoteBlockingIds,
} from "./sessionModel";
import type { ConsoleData } from "./useConsoleData";
import type { ConsoleRoom } from "./useConsoleRoom";
import type { ConsoleProgress } from "./useConsoleProgress";
import type { ConsoleQueue } from "./useConsoleQueue";
import type { ConsoleLocalUpdates } from "./useConsoleLocalUpdates";
import type { ConsoleOutcomes } from "./useConsoleOutcomes";
import type {
  SessionConfirmProps,
  SessionFinalVoteResult,
  SessionItemVoteResult,
} from "./-sessionConsole";

/**
 * The Mesa console's votes over more than one amendment and over the
 * document or the agenda item (part of useSessionConsole, ARQ-13): a bloc,
 * alternatives, the final vote and its annulment, the document's
 * withdrawal, whether a late document is treated, an item's vote, voiding
 * it and its unanimity.
 */
export function useConsoleVotes(
  consoleData: ConsoleData,
  room: ConsoleRoom,
  progress: ConsoleProgress,
  queueState: ConsoleQueue,
  local: ConsoleLocalUpdates,
  outcomes: ConsoleOutcomes,
  confirm: (props: SessionConfirmProps) => Promise<boolean>,
) {
  const {
    api,
    toast,
    t,
    assemblyUrl,
    inControl,
    requireInSession,
    track,
    busy,
    byId,
    documentId,
    document,
    liveState,
    refreshAgenda,
    refreshAmendments,
    refreshDocument,
    refreshLive,
  } = consoleData;
  const {
    refreshOnRollCallMismatch,
    withSeenHeadcount,
    alternativesSeenHeadcount,
  } = room;
  const { itemVotes, refreshItemVotes, storeItemVote } = progress;
  const { cancelBloc } = queueState;
  const {
    upsertAmendments,
    storeDocument,
    refreshUnlessLive,
    onConflict,
    missedScreen,
    documentApi,
  } = local;
  const { offerLapses } = outcomes;
  const alternativesText = useAlternativesVoteText();

  /** Records the vote on the bloc; false when it was not recorded. */
  async function voteBloc(ids: string[], vote: VoteInput): Promise<boolean> {
    if (!requireInSession()) return false;
    const body: BlocVoteBody = {
      items: ids.map((id) => ({
        id,
        updatedAt: byId.value.get(id)?.updatedAt ?? "",
      })),
      vote: withSeenHeadcount(vote),
      project: inControl.value,
    };
    try {
      const result = await track("bloc-vote", () =>
        api.send<BlocVoteDto>(documentApi("/amendments/bloc-vote"), { body }),
      );
      // What the answer leaves out (the sources replaced, the transactionals
      // closed) comes with the vote's own event, or now without the stream.
      upsertAmendments(result.amendments);
      refreshUnlessLive(refreshAmendments);
      const approved = result.decision.vote?.result === "approved";
      const missed = missedScreen(body.project === true, result.projected);
      toast.add({
        id: `session-bloc-vote-${result.decision.id}`,
        title: approved
          ? t("session.blocVote.approved", { count: ids.length }, ids.length)
          : t("session.blocVote.rejected", { count: ids.length }, ids.length),
        description: missed ? t("session.toasts.voteNotProjected") : undefined,
        color: approved && !missed ? "success" : "warning",
        icon: missed ? "i-lucide-monitor-off" : "i-lucide-check",
      });
      cancelBloc();
      const first = result.amendments.find(
        (amendment) => amendment.status === "approved",
      );
      if (first) offerLapses(first, result.warnings);
      return true;
    } catch (error) {
      if (isVoteTie(error)) {
        toast.add({
          id: "session-bloc-vote-tie",
          title: t("session.vote.tieTitle"),
          description: t("session.vote.tieRepeat"),
          color: "warning",
          icon: "i-lucide-scale",
        });
        return false;
      }
      refreshOnRollCallMismatch(error);
      api.notifyError(error, "session.blocVote.errors.record");
      return false;
    }
  }

  /**
   * Records a vote between alternatives. Without a winner and without the
   * Mesa's choice it answers `undecided` and records nothing: the dialog
   * then offers rejecting them all, repeating, or leaving them undecided.
   */
  async function voteAlternatives(input: {
    method: AlternativesVoteBody["method"];
    options: { ids: string[]; count: number }[];
    abstentions: number;
    blank: number;
    invalid: number;
    note: string | null;
    tieResolution?: AlternativesTieResolution;
    winnerOutcome?: AlternativesWinnerOutcome;
    /** A registered vote: each delegation's ballot. */
    ballots?: VoteBallotInput[];
    rollCallHeadcountId?: string;
  }): Promise<
    | { ok: true; vote: VoteDto }
    | { ok: false; undecided: "tie" | "short" | null }
  > {
    if (!requireInSession()) return { ok: false, undecided: null };
    const body: AlternativesVoteBody = {
      method: input.method,
      options: input.options.map((option) => ({
        items: option.ids.map((id) => ({
          id,
          updatedAt: byId.value.get(id)?.updatedAt ?? "",
        })),
        count: option.count,
      })),
      ...(input.method === "secret"
        ? { blank: input.blank, invalid: input.invalid }
        : { abstentions: input.abstentions }),
      // No `present` (M-118): the server takes the roll call's voters or
      // fills the latest count's figure under its lock, as for every vote.
      note: input.note,
      ...(input.tieResolution ? { tieResolution: input.tieResolution } : {}),
      ...(input.winnerOutcome ? { winnerOutcome: input.winnerOutcome } : {}),
      ...(input.method === "roll_call" && (input.ballots?.length ?? 0) > 0
        ? {
            ballots: input.ballots,
            ...(input.rollCallHeadcountId
              ? { rollCallHeadcountId: input.rollCallHeadcountId }
              : {}),
          }
        : {}),
      ...alternativesSeenHeadcount(input),
      project: inControl.value,
    };
    try {
      const result = await track("alternatives", () =>
        api.send<AlternativesVoteDto>(documentApi("/amendments/alternatives"), {
          body,
        }),
      );
      upsertAmendments(result.amendments);
      refreshUnlessLive(refreshAmendments);
      const vote = result.decision.vote!;
      const missed = missedScreen(body.project === true, result.projected);
      const outcome = alternativesText.outcome(vote);
      toast.add({
        id: `session-alternatives-${result.decision.id}`,
        title: t("session.alternatives.recorded"),
        // «Ganó la opción A» has no stop of its own: a separator, as the
        // console joins its parts elsewhere.
        description: missed
          ? `${outcome} · ${t("session.toasts.voteNotProjected")}`
          : outcome,
        color: missed ? "warning" : "success",
        icon: missed ? "i-lucide-monitor-off" : "i-lucide-check",
      });
      cancelBloc();
      const approved = result.amendments.find(
        (amendment) => amendment.status === "approved",
      );
      if (approved) offerLapses(approved, result.warnings);
      return { ok: true, vote };
    } catch (error) {
      const data = sessionErrorData(error);
      if (isVoteTie(error)) {
        return {
          ok: false,
          undecided: data?.undecided === "short" ? "short" : "tie",
        };
      }
      refreshOnRollCallMismatch(error);
      api.notifyError(error, "session.alternatives.errors.record");
      return { ok: false, undecided: null };
    }
  }

  // Final vote --------------------------------------------------------------------

  async function finalVote(
    body: FinalVoteBody,
  ): Promise<SessionFinalVoteResult> {
    if (!requireInSession()) {
      return {
        ok: false,
        conflicts: [],
        undecided: [],
        tie: false,
        pendingPassages: [],
      };
    }
    // The vote goes on screen from the console in control, unless the body
    // says otherwise.
    const asksScreen = body.project !== false && inControl.value;
    try {
      const { projected, ...updated } = await track("final-vote", () =>
        api.send<FinalVoteResultDto>(documentApi("/final-vote"), {
          body: { ...body, vote: withSeenHeadcount(body.vote) },
        }),
      );
      storeDocument(updated);
      refreshUnlessLive(refreshAgenda, refreshAmendments);
      const missed = missedScreen(asksScreen, projected);
      toast.add({
        title:
          updated.finalVote?.result !== "approved"
            ? t("session.toasts.finalRejected")
            : updated.pendingConciliation > 0
              ? t("session.toasts.finalApprovedPending")
              : t("session.toasts.finalApproved"),
        description: missed ? t("session.toasts.voteNotProjected") : undefined,
        color:
          updated.finalVote?.result === "approved" && !missed
            ? "success"
            : "warning",
        icon: missed ? "i-lucide-monitor-off" : "i-lucide-gavel",
      });
      return { ok: true, document: updated };
    } catch (error) {
      const data = sessionErrorData(error);
      const conflicts = Array.isArray(data?.conflicts)
        ? (data.conflicts as ConsolidationConflict[])
        : [];
      const undecidedIds = sessionFinalVoteBlockingIds(error);
      const tie = isVoteTie(error);
      const pending = Array.isArray(data?.pendingPassages)
        ? (data.pendingPassages as Passage[])
        : [];
      if (
        conflicts.length === 0 &&
        undecidedIds.length === 0 &&
        !tie &&
        pending.length === 0
      ) {
        refreshOnRollCallMismatch(error);
        api.notifyError(error, "session.errors.finalVote");
      }
      // The amendments changed since the console read them (one validated,
      // or published, meanwhile): it reads them again to name each.
      if (pending.length > 0 || undecidedIds.length > 0) {
        void refreshAmendments();
      }
      onConflict(error);
      return {
        ok: false,
        conflicts,
        undecided: undecidedIds,
        tie,
        pendingPassages: pending,
      };
    }
  }

  /**
   * Records whether the assembly treats a document that came in late
   * (POST .../late-decision, owner's decision of 2026-12-16): any document
   * of the agenda, not only the one shown. False when it was not recorded.
   * A vote goes on screen from the console in control (the server decides).
   */
  async function decideLateDocument(
    id: string,
    body: LateDocumentDecisionBody,
  ): Promise<boolean> {
    if (!requireInSession()) return false;
    const asksScreen = body.method === "vote" && inControl.value;
    try {
      const result = await track("late-document", () =>
        api.send<LateDocumentDecisionDto>(
          `${assemblyUrl.value}/documents/${encodeURIComponent(id)}/late-decision`,
          {
            body: body.vote
              ? { ...body, vote: withSeenHeadcount(body.vote) }
              : body,
          },
        ),
      );
      refreshUnlessLive(refreshAgenda);
      const missed = missedScreen(asksScreen, result.projected);
      // A vote that does not pass decides the opposite.
      const reversed = result.outcome !== body.decision;
      toast.add({
        title: reversed
          ? t("session.lateDocument.toasts.voteFailed")
          : result.outcome === "treated"
            ? t("session.lateDocument.toasts.treated")
            : t("session.lateDocument.toasts.notTreated"),
        description: missed ? t("session.toasts.voteNotProjected") : undefined,
        color: reversed || missed ? "warning" : "success",
        icon: missed
          ? "i-lucide-monitor-off"
          : reversed
            ? "i-lucide-triangle-alert"
            : "i-lucide-check",
      });
      return true;
    } catch (error) {
      if (isVoteTie(error)) {
        toast.add({
          title: t("session.vote.tieTitle"),
          description: t("session.vote.tieRepeat"),
          color: "warning",
          icon: "i-lucide-scale",
        });
        return false;
      }
      refreshOnRollCallMismatch(error);
      api.notifyError(error, "session.lateDocument.error");
      // Decided meanwhile from another console: the agenda says how.
      if (api.isConflict(error)) void refreshAgenda();
      return false;
    }
  }

  /**
   * Annuls a wrongly recorded final vote (DELETE .../final-vote). The vote
   * stays in the record; the document goes back to awaiting its final vote,
   * loses the consolidated text and its amendments can be decided again.
   */
  async function annulFinalVote(note: string | null): Promise<boolean> {
    const current = document.value;
    // `document` already hides the DTO carried over from the previous
    // document; checked again because its updatedAt must never go to
    // another document's URL.
    if (!current || current.id !== documentId.value) return false;
    const body: FinalVoteVoidBody = {
      updatedAt: current.updatedAt,
      note: note?.trim() ? note.trim() : null,
    };
    try {
      const updated = await track("final-vote-annul", () =>
        api.send<DocumentDto>(documentApi("/final-vote"), {
          method: "DELETE",
          body,
        }),
      );
      storeDocument(updated);
      refreshUnlessLive(refreshAgenda, refreshAmendments);
      toast.add({
        title: t("session.toasts.finalAnnulled"),
        color: "success",
        icon: "i-lucide-rotate-ccw",
      });
      return true;
    } catch (error) {
      api.notifyError(error, "session.errors.annulFinalVote");
      onConflict(error);
      return false;
    }
  }

  /**
   * The Mesa records that the presenter withdraws the document on the
   * console in the room (POST .../withdraw, 2026-12-12), after a question:
   * only a published one without its final vote, in session
   * (roomWithdrawalRefusal). The Mesa has no undo: the Secretaría publishes
   * it again. The authors of its amendments read it in «Avisos».
   */
  async function withdrawDocument(): Promise<boolean> {
    const current = document.value;
    if (!current || current.id !== documentId.value) return false;
    if (busy.value["document-withdraw"] || !requireInSession()) return false;
    const confirmed = await confirm({
      title: t("session.agenda.withdraw.title"),
      description: t("session.agenda.withdraw.description", {
        title: current.title,
      }),
      confirmLabel: t("session.agenda.withdraw.confirm"),
      confirmIcon: "i-lucide-file-x",
      confirmColor: "warning",
    });
    if (!confirmed) return false;
    try {
      const updated = await track("document-withdraw", () =>
        api.send<DocumentDto>(documentApi("/withdraw"), {
          method: "POST",
          body: { updatedAt: current.updatedAt },
        }),
      );
      storeDocument(updated);
      refreshUnlessLive(refreshAgenda, refreshAmendments);
      toast.add({
        title: t("session.toasts.documentWithdrawn"),
        color: "success",
        icon: "i-lucide-file-x",
      });
      return true;
    } catch (error) {
      api.notifyError(error, "session.errors.withdrawDocument");
      onConflict(error);
      return false;
    }
  }

  // Agenda item votes ---------------------------------------------------------------

  /**
   * Records a vote on an agenda item itself (POST .../agenda/[item]/votes)
   * and asks the server to put it on screen. `itemId` is the item the dialog
   * opened on, never the item in debate now: the server projects it only
   * while that item is still in debate and stores it anyway (`projected`
   * false, and the toast says so). `expectedLatestVoteId` is the item's
   * newest vote the dialog saw (CON-8): another recorded since goes back to
   * the dialog (`changed`) with the list read again. A tie the tie rule
   * repeats goes back to the dialog too; an item that turned out to be voted
   * through its documents, or any other refusal, is a toast.
   */
  async function recordItemVote(
    itemId: string,
    input: {
      question: string;
      vote: VoteInput;
      election?: ElectionInput;
      expectedLatestVoteId?: string | null;
    },
  ): Promise<SessionItemVoteResult> {
    if (!requireInSession()) return { ok: false, tie: false };
    const body: ItemVoteBody = {
      question: input.question.trim(),
      vote: withSeenHeadcount(sessionCleanVote(input.vote)),
      ...(input.expectedLatestVoteId !== undefined
        ? { expectedLatestVoteId: input.expectedLatestVoteId }
        : {}),
      ...(input.election
        ? {
            election: {
              ...input.election,
              candidates: input.election.candidates.map((name) => name.trim()),
            },
          }
        : {}),
      project: true,
    };
    try {
      const result = await track("item-vote", () =>
        api.send<ItemVoteResultDto>(
          `${assemblyUrl.value}/agenda/${encodeURIComponent(itemId)}/votes`,
          { body },
        ),
      );
      storeItemVote(result.vote);
      // The echo of its own `vote` event reads the list again (MES-3).
      refreshUnlessLive(refreshItemVotes);
      const approved = result.vote.result === "approved";
      toast.add({
        id: `session-item-vote-${result.vote.id}`,
        title: result.vote.election
          ? t("session.toasts.electionRecorded")
          : approved
            ? t("session.toasts.itemVoteApproved")
            : t("session.toasts.itemVoteRejected"),
        description: result.projected
          ? undefined
          : t("session.toasts.itemVoteNotProjected"),
        color: result.projected && approved ? "success" : "warning",
        icon: result.projected ? "i-lucide-gavel" : "i-lucide-monitor-off",
      });
      return { ok: true, vote: result.vote };
    } catch (error) {
      if (isVoteTie(error)) return { ok: false, tie: true };
      if (errorPayload(error).reason === ITEM_VOTE_CHANGED_REASON) {
        // The dialog says so in place (one notice, no toast) once the list
        // shows the other vote.
        await refreshItemVotes();
        return { ok: false, tie: false, changed: true };
      }
      if (errorPayload(error).reason === ITEM_HAS_VOTED_DOCUMENTS_REASON) {
        toast.add({
          id: `session-item-vote-documents-${itemId}`,
          title: t("session.errors.itemVote"),
          description: t("session.errors.itemHasVotedDocuments"),
          color: "warning",
          icon: "i-lucide-file-check-2",
        });
        // The agenda the console holds did not show those documents voted.
        void refreshAgenda();
        return { ok: false, tie: false };
      }
      refreshOnRollCallMismatch(error);
      api.notifyError(error, "session.errors.itemVote");
      if (api.isConflict(error)) {
        void refreshAgenda();
        void refreshItemVotes();
      }
      return { ok: false, tie: false };
    }
  }

  /**
   * Voids a wrongly recorded item vote (DELETE .../votes/[vote]) once the
   * Mesa confirms it, naming the vote (`summary`, as the console words
   * it). It stays in the record and no longer gives the item's result; the
   * server takes it off the screen if it was there.
   */
  async function voidItemVote(
    vote: VoteDto,
    summary: string,
  ): Promise<boolean> {
    const confirmed = await confirm({
      title: t("session.itemVote.voidTitle"),
      description: t("session.itemVote.voidDescription", { vote: summary }),
      confirmLabel: t("session.itemVote.voidConfirm"),
      confirmIcon: "i-lucide-rotate-ccw",
      confirmColor: "error",
    });
    if (!confirmed) return false;
    // Its lock token as it is now: a live refresh may have arrived meanwhile.
    const fresh = itemVotes.value.find((other) => other.id === vote.id) ?? vote;
    if (fresh.voidedAt || busy.value[`vote-${fresh.id}`]) return false;
    const body: VoteVoidBody = { updatedAt: fresh.updatedAt };
    try {
      const updated = await track(`vote-${fresh.id}`, () =>
        api.send<VoteDto>(
          `${assemblyUrl.value}/votes/${encodeURIComponent(fresh.id)}`,
          { method: "DELETE", body },
        ),
      );
      storeItemVote(updated);
      refreshUnlessLive(refreshItemVotes);
      toast.add({
        id: `session-item-vote-void-${updated.id}`,
        title: t("session.toasts.itemVoteVoided"),
        color: "success",
        icon: "i-lucide-rotate-ccw",
      });
      return true;
    } catch (error) {
      api.notifyError(error, "session.errors.itemVoteVoid");
      if (api.isConflict(error)) void refreshItemVotes();
      return false;
    }
  }

  /**
   * Marks an assent vote in force as unanimous (nobody objected when the
   * Mesa asked), or takes it back (PATCH .../votes/[vote]/unanimity): an
   * agenda item's vote, or the final vote of the document the console shows.
   * Its lock token is the one it holds now (a live refresh may have arrived
   * meanwhile), and the copies of it the console keeps (the item votes, the
   * document and the live state when it is on screen) take the new one.
   */
  async function setVoteUnanimity(
    vote: VoteDto,
    unanimous: boolean,
  ): Promise<boolean> {
    const isDocument = vote.subjectType === "document";
    const current = document.value;
    const fresh = isDocument
      ? current?.id === vote.subjectId && current.finalVote?.id === vote.id
        ? current.finalVote
        : null
      : (itemVotes.value.find((other) => other.id === vote.id) ?? vote);
    // A document vote the console no longer shows as in force is left alone.
    if (
      !fresh ||
      fresh.unanimous === unanimous ||
      busy.value[`vote-${fresh.id}`]
    ) {
      return false;
    }
    const refreshHolder = (): void => {
      if (isDocument) void refreshDocument();
      else void refreshItemVotes();
    };
    const body: VoteUnanimityBody = { unanimous, updatedAt: fresh.updatedAt };
    try {
      const updated = await track(`vote-${fresh.id}`, () =>
        api.send<VoteDto>(
          `${assemblyUrl.value}/votes/${encodeURIComponent(fresh.id)}/unanimity`,
          { method: "PATCH", body },
        ),
      );
      if (isDocument) {
        const shown = document.value;
        if (shown?.finalVote?.id === updated.id) {
          storeDocument({ ...shown, finalVote: updated });
        }
      } else {
        storeItemVote(updated);
      }
      // Its own live event reads the holder again (an item's vote has no
      // document; a final vote is the shown document's, affectsDocumentDto):
      // only without the stream is it read now.
      refreshUnlessLive(isDocument ? refreshDocument : refreshItemVotes);
      if (liveState.value?.vote?.id === updated.id) void refreshLive();
      toast.add({
        id: `session-vote-unanimity-${updated.id}`,
        title: updated.unanimous
          ? t("session.toasts.itemVoteUnanimous")
          : t("session.toasts.itemVoteNotUnanimous"),
        color: "success",
        icon: "i-lucide-check-check",
      });
      return true;
    } catch (error) {
      api.notifyError(error, "session.errors.itemVoteUnanimity");
      if (api.isConflict(error)) {
        refreshHolder();
        if (liveState.value?.vote?.id === fresh.id) void refreshLive();
      }
      return false;
    }
  }

  return {
    voteBloc,
    voteAlternatives,
    finalVote,
    annulFinalVote,
    withdrawDocument,
    decideLateDocument,
    recordItemVote,
    voidItemVote,
    setVoteUnanimity,
  };
}

export type ConsoleVotes = ReturnType<typeof useConsoleVotes>;
