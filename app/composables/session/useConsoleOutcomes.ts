import type { Ref } from "vue";
import type {
  AmendmentDto,
  AmendmentOutcomeDto,
  ApprovalWarnings,
  BulkAssentBody,
  BulkAssentDto,
  BulkLapseBody,
  BulkLapseDto,
  OutcomeAction,
  PassageWordingBody,
  PassageWordingDto,
  VoteInput,
} from "~~/shared/types/api";
import type { AmendmentOp } from "~~/shared/types/content";
import type { Passage } from "~~/shared/utils/content/passages";
import {
  isSessionOpen,
  isVoteTie,
  sessionInadmissionLapseOffer,
  sessionLapseOffer,
  sessionPendingTransactionalIds,
  sessionSettleConfirm,
  type SessionSettleAction,
} from "./sessionModel";
import type { SessionDecisionPlace } from "./decisionFocus";
import { UNDO_TOAST_DURATION_MS } from "./useSessionSpeakers";
import { bulkFailureKey } from "./bulkFailures";
import type { ConsoleData } from "./useConsoleData";
import type { ConsoleRoom } from "./useConsoleRoom";
import type { ConsoleFocus } from "./useConsoleFocus";
import type { ConsoleLocalUpdates } from "./useConsoleLocalUpdates";
import type {
  OutcomeOptions,
  SessionConfirmProps,
  SessionLapseDialog,
  SettleOptions,
} from "./-sessionConsole";

/**
 * Wording and icon of the confirmation of each one-click decision. Only the
 * decisions a key takes (assent with "a", lapse with "l") have a
 * not-debated sentence: `notDebated` is ignored for the others.
 */
const SETTLE_CONFIRM: Record<
  SessionSettleAction,
  { label: string; icon: string; notDebated?: string }
> = {
  assent: {
    label: "session.now.assent",
    icon: "i-lucide-check",
    notDebated: "session.shortcuts.notDebatedAssent",
  },
  formal: {
    label: "session.actions.formal",
    icon: "i-lucide-spell-check",
  },
  withdraw: {
    label: "session.actions.withdraw",
    icon: "i-lucide-undo-2",
  },
  lapse: {
    label: "session.actions.lapse",
    icon: "i-lucide-circle-slash",
    notDebated: "session.shortcuts.notDebatedLapse",
  },
  incorporate: {
    label: "amendment.position.options.accept",
    icon: "i-lucide-thumbs-up",
  },
};

const SUCCESS_KEYS: Record<OutcomeAction["action"], string> = {
  approve: "session.toasts.approved",
  vote: "session.toasts.voted",
  withdraw: "session.toasts.withdrawn",
  lapse: "session.toasts.lapsed",
  reopen: "session.toasts.reopened",
};

/** What the outcomes read of the console's dialogs (useSessionConsole.ts). */
export interface ConsoleOutcomeDialogs {
  confirm: (props: SessionConfirmProps) => Promise<boolean>;
  voteDialog: { place: SessionDecisionPlace };
  lapseDialog: SessionLapseDialog;
  wordingAfterLapse: Ref<string | null>;
  focusAfterDecision: (id: string, place: SessionDecisionPlace) => void;
}

/**
 * The Mesa's decisions on one amendment at a time, the lapses they offer
 * and the wordings of the passages they leave (part of useSessionConsole,
 * ARQ-13).
 */
export function useConsoleOutcomes(
  data: ConsoleData,
  room: ConsoleRoom,
  focus: ConsoleFocus,
  local: ConsoleLocalUpdates,
  dialogs: ConsoleOutcomeDialogs,
) {
  const {
    api,
    toast,
    t,
    te,
    inSession,
    inControl,
    requireInSession,
    track,
    busy,
    byId,
    amendments,
    relations,
    label,
    transactionalsOver,
    refreshAmendments,
  } = data;
  const { refreshOnRollCallMismatch, withSeenHeadcount } = room;
  const { decisionPlaceOf } = focus;
  const {
    upsertAmendment,
    upsertAmendments,
    refreshUnlessLive,
    onConflict,
    missedScreen,
    documentApi,
  } = local;
  const {
    confirm,
    voteDialog,
    lapseDialog,
    wordingAfterLapse,
    focusAfterDecision,
  } = dialogs;

  /**
   * Asks before a one-click decision when it needs it (sessionSettleConfirm):
   * a pending transactional over the amendment would be withdrawn with it,
   * or it was taken by key on an amendment that is not the one in debate.
   * One dialog for both. True when nothing needs asking or it was confirmed.
   */
  async function confirmSettling(
    amendment: AmendmentDto,
    action: SessionSettleAction,
    options: SettleOptions = {},
  ): Promise<boolean> {
    const wording = SETTLE_CONFIRM[action];
    const notDebatedKey = options.notDebated ? wording.notDebated : undefined;
    const pendingCount = sessionPendingTransactionalIds(
      amendment,
      byId.value,
    ).length;
    const plan = sessionSettleConfirm({
      notDebated: Boolean(notDebatedKey),
      pendingTransactionals: pendingCount,
    });
    if (!plan) return true;
    const code = amendment.code ?? t("amendment.unnumberedLabel");
    const sentences = plan.parts.map((part) =>
      part === "not_debated" && notDebatedKey
        ? t(notDebatedKey, { code })
        : (transactionalsOver.consequence(amendment) ?? ""),
    );
    return confirm({
      title:
        plan.title === "not_debated"
          ? t("session.shortcuts.notDebatedTitle", { code })
          : t(
              "session.transactionalOver.confirmTitle",
              { code, count: pendingCount },
              pendingCount,
            ),
      description: sentences.filter(Boolean).join(" "),
      confirmLabel: t(wording.label),
      confirmIcon: wording.icon,
      confirmColor: plan.color,
    });
  }

  /**
   * Runs a one-click decision once confirmed (confirmSettling), on the
   * amendment as it is then: another Mesa device may have decided it, or a
   * request for it may be in flight, while the dialog was open.
   */
  async function settle<T>(
    amendment: AmendmentDto,
    action: SessionSettleAction,
    options: SettleOptions,
    allowed: (fresh: AmendmentDto) => boolean,
    run: (fresh: AmendmentDto) => Promise<T | null>,
  ): Promise<T | null> {
    const before = byId.value.get(amendment.id) ?? amendment;
    if (!allowed(before)) return null;
    if (!(await confirmSettling(before, action, options))) return null;
    const fresh = byId.value.get(amendment.id) ?? before;
    if (busy.value[fresh.id] || !allowed(fresh)) return null;
    return run(fresh);
  }

  // Outcomes ----------------------------------------------------------------------

  async function runOutcome(
    amendment: AmendmentDto,
    action: OutcomeAction,
    options: OutcomeOptions = {},
  ): Promise<AmendmentOutcomeDto | null> {
    // Reopening corrects the record; every other outcome is decided in the
    // room.
    if (action.action !== "reopen" && !requireInSession()) return null;
    const fresh = byId.value.get(amendment.id) ?? amendment;
    // Only a vote goes on screen, and only from the console in control.
    const asksScreen = action.action === "vote" && inControl.value;
    try {
      const result = await track(amendment.id, () =>
        api.send<AmendmentOutcomeDto>(
          documentApi(
            `/amendments/${encodeURIComponent(amendment.id)}/outcome`,
          ),
          { body: { ...action, updatedAt: fresh.updatedAt } },
        ),
      );
      upsertAmendment(result.amendment);
      // Approving a transactional changes its sources; reopening may give
      // them back. The change's own live event reads them again.
      if (
        result.amendment.kind === "transactional" ||
        action.action === "reopen"
      ) {
        refreshUnlessLive(refreshAmendments);
      }

      const missed = missedScreen(asksScreen, result.projected);
      if (options.toast !== false) {
        const code = result.amendment.code ?? label(result.amendment.id);
        const resultKey =
          action.action === "vote"
            ? result.amendment.status === "approved"
              ? "session.toasts.voteApproved"
              : "session.toasts.voteRejected"
            : SUCCESS_KEYS[action.action];
        toast.add({
          id: `session-outcome-${result.amendment.id}`,
          title: t(resultKey, { code }),
          description: missed
            ? t("session.toasts.voteNotProjected")
            : undefined,
          color:
            result.amendment.status === "rejected" || missed
              ? "warning"
              : "success",
          icon: missed ? "i-lucide-monitor-off" : "i-lucide-check",
          ...(action.action === "reopen"
            ? {}
            : { duration: UNDO_TOAST_DURATION_MS }),
          actions:
            action.action === "reopen"
              ? undefined
              : [
                  {
                    label: t("session.actions.undo"),
                    color: "neutral",
                    variant: "outline",
                    onClick: () => {
                      void reopen(result.amendment, options.place);
                    },
                  },
                ],
        });
      }

      if (options.offer !== false) {
        offerLapses(result.amendment, result.warnings);
        // It now shares a passage with approved ones: the Mesa words it,
        // or sees the deletion that wins (user's decisions of 2026-11-19).
        if (
          result.amendment.status === "approved" &&
          (result.warnings?.overlapsWithApproved.length ?? 0) > 0
        ) {
          wordingAfterLapse.value = result.amendment.id;
        }
      }
      if (action.action !== "vote" && options.place) {
        focusAfterDecision(result.amendment.id, options.place);
      }
      return result;
    } catch (error) {
      if (isVoteTie(error)) {
        toast.add({
          id: `session-tie-${amendment.id}`,
          title: t("session.vote.tieTitle"),
          description: t("session.vote.tieRepeat"),
          color: "warning",
          icon: "i-lucide-scale",
        });
        return null;
      }
      refreshOnRollCallMismatch(error);
      api.notifyError(error, "session.errors.outcome");
      onConflict(error);
      return null;
    }
  }

  function offerLapses(
    target: AmendmentDto,
    warnings: ApprovalWarnings | null,
  ): void {
    const offer = sessionLapseOffer(
      target,
      amendments.value,
      relations.value,
      warnings,
    );
    // Lapsing asks for an open session (lapseMany): no offer it cannot keep.
    if (offer.lapse.length === 0 || !inSession.value) return;
    lapseDialog.targetId = target.id;
    lapseDialog.cause = target.status === "approved" ? "approved" : "dropped";
    lapseDialog.lapse = offer.lapse;
    lapseDialog.open = true;
  }

  /**
   * After declaring amendments inadmissible, one offer for what depended on
   * any of them (sessionInadmissionLapseOffer), on the first one's title
   * when it is the only one.
   */
  function offerInadmissionLapses(ids: string[]): void {
    const offer = sessionInadmissionLapseOffer(
      ids,
      amendments.value,
      relations.value,
    );
    // An admission is decided outside a session too, a lapse is not
    // (lapseMany): no offer the Mesa cannot carry out.
    if (offer.lapse.length === 0 || !inSession.value) return;
    lapseDialog.targetId = ids.length === 1 ? ids[0]! : null;
    lapseDialog.cause = "dropped";
    lapseDialog.lapse = offer.lapse;
    lapseDialog.open = true;
  }

  // Wordings ------------------------------------------------------------------

  /** Sets the Mesa's wording of a passage (PUT .../wordings). */
  async function setWording(
    passage: Pick<Passage, "amendmentIds" | "blockIds">,
    ops: AmendmentOp[],
  ): Promise<boolean> {
    try {
      const body: PassageWordingBody = {
        amendmentIds: passage.amendmentIds,
        blockIds: passage.blockIds,
        ops,
      };
      await track("wording", () =>
        api.send<PassageWordingDto>(documentApi("/wordings"), {
          method: "PUT",
          body,
        }),
      );
      // The dialog closes as soon as the server answers; the list (with the
      // wordings the preview reads) is reloaded behind it (MES-4). A
      // pending reopen after an approval is spent: this passage is worded.
      if (
        wordingAfterLapse.value &&
        passage.amendmentIds.includes(wordingAfterLapse.value)
      ) {
        wordingAfterLapse.value = null;
      }
      void refreshAmendments();
      toast.add({
        title: t("session.wording.saved"),
        color: "success",
        icon: "i-lucide-pen-line",
      });
      return true;
    } catch (error) {
      api.notifyError(error, "session.errors.wording");
      onConflict(error);
      void refreshAmendments();
      return false;
    }
  }

  /** Removes a wording: the passage goes back to the automatic proposal. */
  async function removeWording(wordingId: string): Promise<boolean> {
    try {
      await track(`wording-${wordingId}`, () =>
        api.send(documentApi(`/wordings/${encodeURIComponent(wordingId)}`), {
          method: "DELETE",
        }),
      );
      // Closes without waiting for the reload, as setWording (MES-4).
      void refreshAmendments();
      return true;
    } catch (error) {
      api.notifyError(error, "session.errors.wording");
      onConflict(error);
      return false;
    }
  }

  /**
   * Approves by assent or as a formal correction ("de forma"), asking first
   * when a pending transactional over it would be withdrawn
   * (confirmSettling). Nothing is sent once it is no longer open.
   */
  function approve(
    amendment: AmendmentDto,
    method: "assent" | "proponent" | "formal",
    options: SettleOptions = {},
  ) {
    const place = options.place ?? decisionPlaceOf(amendment.id);
    return settle(
      amendment,
      method === "proponent" ? "incorporate" : method,
      options,
      isSessionOpen,
      (fresh) => runOutcome(fresh, { action: "approve", method }, { place }),
    );
  }

  function vote(amendment: AmendmentDto, input: VoteInput) {
    // The place is only for the toast's undo: the form moves the focus as
    // it closes (focusAfterVote).
    return runOutcome(
      amendment,
      { action: "vote", vote: withSeenHeadcount(input) },
      { place: voteDialog.place },
    );
  }

  // The outcome endpoint settles only what the Mesa can decide now:
  // validated and admitted. Nothing is lapsed before the Secretaría
  // validates it or while the assembly has not agreed to treat it. Both ask
  // first when a pending transactional over it would be withdrawn.
  function withdraw(amendment: AmendmentDto, options: SettleOptions = {}) {
    const place = options.place ?? decisionPlaceOf(amendment.id);
    return settle(amendment, "withdraw", options, isSessionOpen, (fresh) =>
      runOutcome(fresh, { action: "withdraw" }, { place }),
    );
  }

  function lapse(amendment: AmendmentDto, options: SettleOptions = {}) {
    const place = options.place ?? decisionPlaceOf(amendment.id);
    return settle(amendment, "lapse", options, isSessionOpen, (fresh) =>
      runOutcome(fresh, { action: "lapse" }, { place }),
    );
  }

  /**
   * Withdraws a presented amendment that is not open to a decision yet, on
   * behalf of whoever presented it (POST .../withdraw: its authors or the
   * Mesa, until it is decided): a member's transactional the main authors
   * have not answered yet, or a late amendment the assembly has not agreed
   * to treat. Undone from the toast by reopening it.
   */
  async function withdrawSubmission(
    amendment: AmendmentDto,
    place: SessionDecisionPlace = decisionPlaceOf(amendment.id),
  ): Promise<AmendmentDto | null> {
    const fresh = byId.value.get(amendment.id) ?? amendment;
    if (fresh.status !== "submitted") return null;
    try {
      const updated = await track(fresh.id, () =>
        api.send<AmendmentDto>(
          documentApi(`/amendments/${encodeURIComponent(fresh.id)}/withdraw`),
        ),
      );
      upsertAmendment(updated);
      toast.add({
        id: `session-outcome-${updated.id}`,
        title: t("session.toasts.withdrawn", {
          code: updated.code ?? label(updated.id),
        }),
        color: "success",
        icon: "i-lucide-check",
        duration: UNDO_TOAST_DURATION_MS,
        actions: [
          {
            label: t("session.actions.undo"),
            color: "neutral",
            variant: "outline",
            onClick: () => {
              void reopen(updated, place);
            },
          },
        ],
      });
      focusAfterDecision(updated.id, place);
      return updated;
    } catch (error) {
      api.notifyError(error, "session.errors.outcome");
      onConflict(error);
      return null;
    }
  }

  /**
   * Reopens a decision. One taken in a vote between alternatives voids
   * that vote and reopens every amendment it decided, so it asks first and
   * says which (user's decision of 2026-11-20).
   */
  async function reopen(
    amendment: AmendmentDto,
    place: SessionDecisionPlace = decisionPlaceOf(amendment.id),
  ) {
    const vote = amendment.outcomeVote;
    const several = [
      ...(vote?.options ?? []).flatMap((option) => option.amendmentIds),
      ...(vote?.blocAmendmentIds ?? []),
    ];
    if (vote && several.length > 0) {
      // Those the vote decided: a winner it kept undecided is not reopened.
      const others = several
        .filter(
          (id) =>
            id !== amendment.id &&
            byId.value.get(id)?.outcomeVote?.id === vote.id,
        )
        .map((id) => label(id));
      const confirmed = await confirm({
        title: t("session.alternatives.reopenTitle", {
          code: label(amendment.id),
        }),
        description:
          others.length > 0
            ? t("session.alternatives.reopenDescription", {
                codes: others.join(", "),
              })
            : t("session.alternatives.reopenDescriptionAlone"),
        confirmLabel:
          others.length > 0
            ? t("session.alternatives.reopenConfirm")
            : t("session.alternatives.reopenConfirmAlone"),
        confirmIcon: "i-lucide-rotate-ccw",
        confirmColor: "warning",
      });
      if (!confirmed) return null;
      return runOutcome(
        amendment,
        { action: "reopen", wholeVote: true },
        { offer: false, place },
      );
    }
    return runOutcome(amendment, { action: "reopen" }, { offer: false, place });
  }

  /**
   * Marks several undecided amendments as lapsed in one request (POST
   * .../amendments/lapse): one after another, every lapse made the whole
   * room refetch, and under load each one waited for the others.
   */
  async function lapseMany(ids: string[]): Promise<number> {
    if (!requireInSession()) return 0;
    const items: BulkLapseBody["items"] = [];
    let documentOf: string | null = null;
    for (const id of ids) {
      const amendment = byId.value.get(id);
      if (!amendment || !isSessionOpen(amendment)) continue;
      documentOf ??= amendment.documentId;
      if (amendment.documentId !== documentOf) continue;
      items.push({ id: amendment.id, updatedAt: amendment.updatedAt });
    }
    if (items.length === 0) return 0;
    let done: number;
    try {
      const response = await track("lapse-many", () =>
        api.send<BulkLapseDto>(documentApi("/amendments/lapse"), {
          body: { items } satisfies BulkLapseBody,
        }),
      );
      upsertAmendments(response.results.map((result) => result.amendment));
      done = response.results.length;
      // Lapsing closes the transactionals over it: the change's own live
      // event reads the rest of the list again.
      refreshUnlessLive(refreshAmendments);
      // Each one that could not lapse (decided or changed meanwhile), with
      // the reason the server gave, worded here as the single lapse's
      // refusal would be (never the server's Spanish message).
      if (response.failed.length > 0) {
        toast.add({
          title: t("session.errors.outcome"),
          description: response.failed
            .map(
              (entry) =>
                `${label(entry.id)}: ${t(bulkFailureKey(entry, (key) => te(key)))}`,
            )
            .join(" · "),
          color: "warning",
          icon: "i-lucide-triangle-alert",
        });
      }
    } catch (error) {
      api.notifyError(error, "session.errors.outcome");
      onConflict(error);
      // Part of it may have lapsed before the error.
      void refreshAmendments();
      return 0;
    }
    if (done > 0) {
      toast.add({
        title: t("session.toasts.lapsedMany", { count: done }, done),
        color: done === items.length ? "success" : "warning",
        icon: "i-lucide-check",
      });
    }
    return done;
  }

  /** Approves by assent every amendment of the plan, one after another. */
  async function bulkAssent(ids: string[]): Promise<number> {
    if (!requireInSession()) return 0;
    const items: BulkAssentBody["items"] = [];
    let documentOf: string | null = null;
    for (const id of ids) {
      const amendment = byId.value.get(id);
      if (!amendment || !isSessionOpen(amendment)) continue;
      // A transactional proposed over it since the plan was made: it
      // would be withdrawn without anyone saying so.
      if (sessionPendingTransactionalIds(amendment, byId.value).length > 0) {
        continue;
      }
      documentOf ??= amendment.documentId;
      if (amendment.documentId !== documentOf) continue;
      items.push({ id: amendment.id, updatedAt: amendment.updatedAt });
    }
    // The whole bloc in one request (user's decision of 2026-11-20): one
    // after another, every approval made the whole room refetch, and under
    // that load each one took seconds.
    let results: AmendmentOutcomeDto[] = [];
    if (items.length > 0) {
      try {
        const response = await track("bulk-assent", () =>
          api.send<BulkAssentDto>(documentApi("/amendments/assent"), {
            body: { items } satisfies BulkAssentBody,
          }),
        );
        results = response.results;
        upsertAmendments(results.map((result) => result.amendment));
      } catch (error) {
        // Stopped by an error, part of the bloc may be approved already:
        // the list is read again, and no count is given (it would say
        // none were approved).
        api.notifyError(error, "session.errors.outcome");
        onConflict(error);
        void refreshAmendments();
        return 0;
      }
    }
    const done = results.length;
    toast.add({
      title: t("session.toasts.assentMany", { count: done }, done),
      // Against what was sent: the ones skipped above (decided meanwhile,
      // under a pending transactional, of another document) are no failure.
      color: done > 0 && done === items.length ? "success" : "warning",
      icon: "i-lucide-check-check",
    });

    // One lapse offer for the whole batch.
    const lapseIds = new Set<string>();
    for (const result of results) {
      const offer = sessionLapseOffer(
        result.amendment,
        amendments.value,
        relations.value,
        result.warnings,
      );
      offer.lapse.forEach((id) => lapseIds.add(id));
    }
    if (lapseIds.size > 0) {
      lapseDialog.targetId = null;
      lapseDialog.cause = "approved";
      lapseDialog.lapse = [...lapseIds];
      lapseDialog.open = true;
    }
    // What the approvals closed (transactionals over them): the bloc's own
    // live events read the list again.
    refreshUnlessLive(refreshAmendments);
    return done;
  }

  return {
    confirmSettling,
    offerLapses,
    offerInadmissionLapses,
    setWording,
    removeWording,
    approve,
    vote,
    withdraw,
    lapse,
    withdrawSubmission,
    reopen,
    lapseMany,
    bulkAssent,
  };
}

export type ConsoleOutcomes = ReturnType<typeof useConsoleOutcomes>;
