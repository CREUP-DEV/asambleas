import type { Ref } from "vue";
import type {
  AmendmentDto,
  LiveStateBody,
  LiveStateDto,
  LiveTally,
} from "~~/shared/types/api";
import type { LiveBlocPurpose } from "~~/shared/constants/domain";
import { liveStateClearsOnly } from "~~/shared/utils/sessionGate";
import { numberedAgendaTitle } from "~/utils/agendaTree";
import {
  isSessionPublishable,
  sessionLeavesPendingVote,
  type SessionAgendaTarget,
} from "./sessionModel";
import { latestTallySender } from "./liveTally";
import type { ConsoleData } from "./useConsoleData";
import type { ConsoleProgress } from "./useConsoleProgress";
import type { ConsoleQueue } from "./useConsoleQueue";
import type { ConsoleFocus } from "./useConsoleFocus";
import type { ConsoleAmendments } from "./useConsoleAmendments";
import {
  SPEAKERS_VISIBLE_BUSY_KEY,
  type SessionConfirmProps,
  type SessionCursor,
} from "./-sessionConsole";

/** What moving the debate reads of the console's dialogs. */
export interface ConsoleLiveStateDialogs {
  confirm: (props: SessionConfirmProps) => Promise<boolean>;
  /** Counts the documents this console put in debate (useSessionConsole). */
  documentScrolls: Ref<number>;
}

/**
 * What the Mesa console puts in the live state (part of useSessionConsole,
 * ARQ-13): what is debated, with control of the projection, or only this
 * console's cursor without it; the bloc or the alternatives on screen, the
 * message, the recess, the speaking limit, who sees the turns, and a
 * secret vote's running count.
 */
export function useConsoleLiveState(
  data: ConsoleData,
  progress: ConsoleProgress,
  queueState: ConsoleQueue,
  focus: ConsoleFocus,
  amendmentActions: ConsoleAmendments,
  dialogs: ConsoleLiveStateDialogs,
) {
  const {
    api,
    toast,
    t,
    assemblyUrl,
    agenda,
    agendaRows,
    liveFollower,
    liveState,
    inControl,
    cursor,
    debate,
    documentId,
    byId,
    label,
    busy,
    requireInSession,
    track,
  } = data;
  const { itemTreatment } = progress;
  const { nextAmendment } = queueState;
  const { focusedId } = focus;
  const { publishAmendments } = amendmentActions;
  const { confirm, documentScrolls } = dialogs;

  // Live state ------------------------------------------------------------------

  /**
   * Changes the live state. `key` is the busy key it holds: "live" (what is
   * debated, which the debate buttons wait for) unless the change is
   * something else, such as who sees the speaking turns.
   */
  async function setLive(
    body: LiveStateBody,
    options: { silent?: boolean; key?: string } = {},
  ): Promise<boolean> {
    if (!liveStateClearsOnly(body) && !requireInSession()) return false;
    try {
      const answer = await track(options.key ?? "live", () =>
        api.send<LiveStateDto>(`${assemblyUrl.value}/live-state`, {
          method: "PUT",
          body,
        }),
      );
      // A push of a later change may have come first: it stays.
      liveState.value = liveFollower.fetched(answer) ?? answer;
      return true;
    } catch (error) {
      if (!options.silent) api.notifyError(error, "session.errors.live");
      return false;
    }
  }

  /**
   * Moves what the console debates: with control, what is on screen (the
   * live state); without it, only this console's cursor, with the same
   * rules (a document brings its agenda item, another document drops the
   * amendment). Nothing is sent then, so the session need not be open.
   */
  async function moveDebate(body: LiveStateBody): Promise<boolean> {
    if (inControl.value) {
      if (!(await confirmLeavingVote(body))) return false;
      return setLive(body);
    }
    const from = debate.value;
    const next: SessionCursor = {
      agendaItemId: from?.agendaItemId ?? null,
      documentId: from?.documentId ?? null,
      amendmentId: from?.amendmentId ?? null,
    };
    if (body.agendaItemId !== undefined) next.agendaItemId = body.agendaItemId;
    if (body.documentId !== undefined) {
      if (body.documentId !== next.documentId) next.amendmentId = null;
      next.documentId = body.documentId;
      const owner = body.documentId
        ? agenda.value?.documents.find((entry) => entry.id === body.documentId)
        : undefined;
      if (owner && body.agendaItemId === undefined) {
        next.agendaItemId = owner.agendaItemId;
      }
    }
    if (body.amendmentId !== undefined) next.amendmentId = body.amendmentId;
    cursor.value = next;
    return true;
  }

  /**
   * Leaving an agenda item whose vote is not recorded yet asks first, on
   * the console that presents (user's decision of 2026-11-20): the item
   * stays pending until its vote is recorded (sessionLeavesPendingVote).
   */
  async function confirmLeavingVote(body: LiveStateBody): Promise<boolean> {
    if (body.agendaItemId === undefined) return true;
    const fromId = liveState.value?.agendaItemId ?? null;
    const leaves = sessionLeavesPendingVote(
      agenda.value?.items ?? [],
      (itemId) => itemTreatment(itemId)?.awaitingVote ?? false,
      fromId,
      body.agendaItemId,
    );
    if (!leaves) return true;
    const row = agendaRows.value.find((entry) => entry.item.id === fromId);
    const item = row
      ? numberedAgendaTitle(
          row.number,
          row.item.title,
          t("agenda.unlisted.inText"),
        )
      : "";
    return confirm({
      title: t("session.leaveVote.title"),
      description: t("session.leaveVote.description", { item }),
      confirmLabel: t("session.leaveVote.confirm"),
      confirmIcon: "i-lucide-skip-forward",
      confirmColor: "warning",
    });
  }

  function debateAgendaItem(itemId: string): Promise<boolean> {
    return moveDebate({
      agendaItemId: itemId,
      documentId: null,
      amendmentId: null,
      voteId: null,
    });
  }

  async function debateDocument(target: {
    id: string;
    agendaItemId: string;
  }): Promise<boolean> {
    const ok = await moveDebate({
      agendaItemId: target.agendaItemId,
      documentId: target.id,
      amendmentId: null,
      voteId: null,
    });
    if (ok) {
      documentId.value = target.id;
      documentScrolls.value++;
    }
    return ok;
  }

  function debateAmendment(amendment: AmendmentDto): Promise<boolean> {
    return moveDebate({
      documentId: amendment.documentId,
      amendmentId: amendment.id,
      voteId: null,
    });
  }

  /**
   * Puts an amendment under debate from its card, its row or "Siguiente".
   * Debating shows it on the projection, and the projection shows only
   * public amendments (the server answers 409 otherwise):
   * - one that is validated but private asks first, and whoever can publish
   *   it makes it public and debates it in one go;
   * - anyone else is told the Secretaría has to publish it, and nothing is
   *   sent.
   * Moving the debate to another document than the one the room follows
   * asks first too: the projection and every attendee move with it.
   */
  async function requestDebate(amendment: AmendmentDto): Promise<boolean> {
    const fresh = byId.value.get(amendment.id) ?? amendment;
    // Without control nothing goes on screen: no publication, nothing to ask.
    if (!inControl.value) return debateAmendment(fresh);
    const code = label(fresh.id);
    const isPrivate = fresh.publishedAt === null;
    if (isPrivate && !isSessionPublishable(fresh)) {
      toast.add({
        id: `session-debate-private-${fresh.id}`,
        title: t("session.debateConfirm.needsPublish", { code }),
        color: "info",
        icon: "i-lucide-eye-off",
      });
      return false;
    }
    const liveDocument = liveState.value?.documentId ?? null;
    const otherDocument =
      liveDocument !== null && liveDocument !== fresh.documentId;
    const moveHint = otherDocument
      ? t("session.debateConfirm.otherDocument")
      : null;
    if (isPrivate) {
      const confirmed = await confirm({
        title: t("session.debateConfirm.title", { code }),
        description: [t("session.debateConfirm.description"), moveHint]
          .filter(Boolean)
          .join(" "),
        confirmLabel: t("session.debateConfirm.publishAndDebate"),
        confirmIcon: "i-lucide-eye",
      });
      if (!confirmed) return false;
      // Control lost while asking (its toast already said so): nothing goes
      // on screen, so nothing is published; only this console's cursor moves.
      if (!inControl.value) return debateAmendment(fresh);
      if (!(await publishAmendments([fresh.id]))) return false;
    } else if (moveHint) {
      const confirmed = await confirm({
        title: t("session.debateConfirm.otherDocumentTitle", { code }),
        description: moveHint,
        confirmLabel: t("session.debateConfirm.moveDebate"),
        confirmIcon: "i-lucide-radio",
      });
      // Lost control meanwhile: debateAmendment (moveDebate) then moves only
      // this console's cursor.
      if (!confirmed) return false;
    }
    return debateAmendment(byId.value.get(fresh.id) ?? fresh);
  }

  function clearDebatedAmendment(): Promise<boolean> {
    return moveDebate({ amendmentId: null, voteId: null });
  }

  /**
   * Takes the document out of the debate and keeps its agenda item: the
   * console goes back to the item, with its documents and the next item.
   * Clearing the item too would offer the first agenda item again.
   */
  function clearDebatedDocument(): Promise<boolean> {
    return moveDebate({ documentId: null, amendmentId: null, voteId: null });
  }

  /**
   * Ends the debate: nothing stays under debate, so the console offers the
   * first agenda item again and attendees see that nothing is debated.
   */
  function clearDebate(): Promise<boolean> {
    return moveDebate({
      agendaItemId: null,
      documentId: null,
      amendmentId: null,
      voteId: null,
    });
  }

  /**
   * Puts a bloc on screen («Se propone aprobar en bloque»; with a purpose,
   * «Se propone admitir a debate» or «Se propone no admitir»), in place of
   * the amendment or the vote on it. Only the console in control, on the
   * document on screen (or none yet): moving the room to another document
   * asks first, as debating an amendment of it does.
   */
  async function projectBloc(
    ids: string[],
    /**
     * A proposal to admit late amendments or not instead (user's decision
     * of 2026-11-21): published ones pending admission.
     */
    purpose: LiveBlocPurpose | null = null,
  ): Promise<boolean> {
    if (!inControl.value || ids.length === 0) return false;
    const liveDocument = liveState.value?.documentId ?? null;
    if (liveDocument !== null && liveDocument !== documentId.value) {
      const confirmed = await confirm({
        title: t("session.bloc.otherDocumentTitle"),
        description: t("session.debateConfirm.otherDocument"),
        confirmLabel: t("session.debateConfirm.moveDebate"),
        confirmIcon: "i-lucide-radio",
      });
      if (!confirmed) return false;
    }
    return setLive({
      amendmentBloc: ids,
      amendmentBlocPurpose: purpose,
      amendmentId: null,
      voteId: null,
    });
  }

  /**
   * Takes the bloc, or the proposal on admission, off the screen; the
   * document stays.
   */
  function unprojectBloc(): Promise<boolean> {
    return setLive({ amendmentBloc: null });
  }

  /** Puts the options on screen, as a bloc split in alternatives. */
  async function projectAlternatives(options: string[][]): Promise<boolean> {
    if (!inControl.value || options.some((ids) => ids.length === 0)) {
      return false;
    }
    const liveDocument = liveState.value?.documentId ?? null;
    if (liveDocument !== null && liveDocument !== documentId.value) {
      const confirmed = await confirm({
        title: t("session.bloc.otherDocumentTitle"),
        description: t("session.debateConfirm.otherDocument"),
        confirmLabel: t("session.debateConfirm.moveDebate"),
        confirmIcon: "i-lucide-radio",
      });
      if (!confirmed) return false;
    }
    return setLive({
      amendmentBloc: options.flat(),
      amendmentBlocOptions: options,
      amendmentId: null,
      voteId: null,
    });
  }

  /**
   * "Siguiente": debates the next amendment the Mesa can decide and makes
   * it the target of the keyboard shortcuts.
   */
  async function debateNext(): Promise<boolean> {
    const next = nextAmendment.value;
    if (!next) return false;
    const ok = await requestDebate(next);
    if (ok) focusedId.value = next.id;
    return ok;
  }

  /** Moves the debate to an agenda item and, if it has one, its document. */
  function debateAgendaTarget(target: SessionAgendaTarget): Promise<boolean> {
    return target.document
      ? debateDocument(target.document)
      : debateAgendaItem(target.row.item.id);
  }

  /**
   * Whether attendees see who has the floor and who is next. It holds its
   * own busy key: flipping it must not hold up the debate buttons.
   */
  function setSpeakersVisible(visible: boolean): Promise<boolean> {
    return setLive(
      { speakersVisible: visible },
      { key: SPEAKERS_VISIBLE_BUSY_KEY },
    );
  }

  function setMessage(message: string | null): Promise<boolean> {
    return setLive({ message: message?.trim() ? message.trim() : null });
  }

  /**
   * Calls a recess, or changes when it resumes (an ISO instant, or null when
   * the Mesa does not say); null ends it. The projection shows it.
   */
  function setRecess(
    recess: { until: string | null } | null,
  ): Promise<boolean> {
    return setLive({ recess }, { key: "recess" });
  }

  /**
   * A secret vote's running count for the projection (POST .../live-tally),
   * at most every TALLY_SEND_MS, the last one always; null ends it at once.
   * Memory only on the server: the vote is recorded as usual once counted.
   */
  const TALLY_SEND_MS = 120;
  let tallyTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingTally: LiveTally | null = null;
  /**
   * What the open vote form announces, whoever controls the projection:
   * sent again once this console may show it (resendFormTally).
   */
  let formTally: LiveTally | null = null;
  // One POST at a time, in order, the latest waiting one only: a count sent
  // after the null that ended it would put it back on screen.
  const postTally = latestTallySender((tally) =>
    api.send(`${assemblyUrl.value}/live-tally`, {
      method: "POST",
      body: { tally },
    }),
  );
  function sendTally(): void {
    tallyTimer = undefined;
    postTally(pendingTally);
  }
  function pushTally(tally: LiveTally | null): void {
    formTally = tally;
    // Only the console in control shows the count (the server ignores the
    // rest), so another console's form never clears it either.
    if (!inControl.value) return;
    pendingTally = tally;
    if (tally === null) {
      clearTimeout(tallyTimer);
      sendTally();
      return;
    }
    if (!tallyTimer) tallyTimer = setTimeout(sendTally, TALLY_SEND_MS);
  }
  /**
   * The server keeps the count in memory only, and lets only the console
   * in control show it: once this console gets control, or after the
   * stream missed changes (a restart forgets both the count and who holds
   * control) and its beat says it holds it again, the open form's count
   * goes back on screen at once instead of at the form's next repeat.
   */
  function resendFormTally(): void {
    // Not while saving (most likely this vote): its result would be
    // covered again; the form's repeat sends it later.
    if (Object.values(busy.value).some(Boolean)) return;
    if (formTally && inControl.value) pushTally(formTally);
  }
  watch(inControl, (now) => {
    if (now) resendFormTally();
  });
  // A tab closed or reloaded mid-count ends it on screen at once (the form
  // never unmounts then), instead of after LIVE_TALLY_TTL_MS; a tab back
  // from the browser's page cache puts it back.
  useEventListener("pagehide", () => {
    if (!formTally || !inControl.value) return;
    api
      .send(`${assemblyUrl.value}/live-tally`, {
        method: "POST",
        body: { tally: null },
        keepalive: true,
      })
      .catch(() => undefined);
  });
  useEventListener("pageshow", (event: PageTransitionEvent) => {
    if (event.persisted) resendFormTally();
  });

  /** The default limit of a speaking turn, in seconds. */
  function setSpeakingLimit(seconds: number): Promise<boolean> {
    return setLive(
      { speakingLimitSeconds: seconds },
      { key: "speaking-limit" },
    );
  }

  // Votes on the projection are the server's job: it points the live state at
  // every vote it records (and at what was voted) and clears it when that
  // vote is voided (amendment reopened, final vote annulled), recording a
  // `live_changed` event that onLive picks up. The console never sends a
  // voteId after a vote: a late request could put a voided result back on
  // screen.

  return {
    setLive,
    moveDebate,
    debateAgendaItem,
    debateDocument,
    debateAmendment,
    requestDebate,
    clearDebatedAmendment,
    clearDebatedDocument,
    clearDebate,
    projectBloc,
    unprojectBloc,
    projectAlternatives,
    debateNext,
    debateAgendaTarget,
    setSpeakersVisible,
    setMessage,
    setRecess,
    pushTally,
    resendFormTally,
    setSpeakingLimit,
  };
}

export type ConsoleLiveState = ReturnType<typeof useConsoleLiveState>;
