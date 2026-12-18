import type {
  AdmissionBody,
  AmendmentAdmissionDto,
  AmendmentDto,
  DocumentAmendmentsDto,
  PositionBody,
  PublishAmendmentsBody,
  RelationBody,
  RelationDto,
  TransactionalBody,
  ValidateAmendmentsBody,
} from "~~/shared/types/api";
import type { ProponentPosition } from "~~/shared/constants/domain";
import { amendmentRule } from "~~/shared/utils/positions";
import {
  isSessionIncorporated,
  isSessionPendingAdmission,
  isSessionPublishable,
  isVoteTie,
  sessionValidationIds,
  type SessionAdmissionDecision,
} from "./sessionModel";
import { UNDO_TOAST_DURATION_MS } from "./useSessionSpeakers";
import type { ConsoleData } from "./useConsoleData";
import type { ConsoleRoom } from "./useConsoleRoom";
import type { ConsoleFocus } from "./useConsoleFocus";
import type { ConsoleLocalUpdates } from "./useConsoleLocalUpdates";
import type { ConsoleOutcomes } from "./useConsoleOutcomes";

/**
 * What the Mesa console records about amendments besides their outcome
 * (part of useSessionConsole, ARQ-13): the main presenter's answer, the
 * admission of late ones, the Secretaría's validation and publication,
 * relations, transactionals and their acceptances.
 */
export function useConsoleAmendments(
  data: ConsoleData,
  room: ConsoleRoom,
  focus: ConsoleFocus,
  local: ConsoleLocalUpdates,
  outcomes: ConsoleOutcomes,
  /** Opens the admission dialog (the toast's undo of a decision). */
  openAdmission: (ids: string[], decision: SessionAdmissionDecision) => void,
) {
  const {
    api,
    toast,
    t,
    track,
    byId,
    documentId,
    document,
    amendmentsDto,
    amendments,
    label,
    refreshAmendments,
  } = data;
  const { refreshOnRollCallMismatch, withSeenHeadcount } = room;
  const { focusCard } = focus;
  const {
    upsertAmendment,
    storeAmendmentList,
    storeAmendments,
    refreshUnlessLive,
    onConflict,
    documentApi,
  } = local;
  const { confirmSettling, offerLapses, offerInadmissionLapses } = outcomes;

  // Proponent position ------------------------------------------------------------

  /**
   * Records the answer the document's main presenter gives in the room
   * (accept, reject, transact). The comment already stored is kept: the
   * console only changes the position itself. The position it last saw
   * travels with it, so two people answering at once get a conflict instead
   * of overwriting each other. In a document that incorporates accepted
   * amendments, accepting approves it at once and changing the answer
   * reopens it: the toast says which.
   */
  async function setPosition(
    amendment: AmendmentDto,
    position: ProponentPosition,
  ): Promise<AmendmentDto | null> {
    // Accepting where accepted amendments are incorporated (always a
    // formal one, amendmentRule) approves it, which withdraws a pending
    // transactional over it: ask first.
    if (
      position === "accept" &&
      amendmentRule(
        amendment.kind,
        document.value?.acceptedAmendments ?? "vote",
      ) === "incorporate" &&
      !(await confirmSettling(
        byId.value.get(amendment.id) ?? amendment,
        "incorporate",
      ))
    ) {
      return null;
    }
    const fresh = byId.value.get(amendment.id) ?? amendment;
    const body: PositionBody = {
      position,
      comment: fresh.position?.comment ?? null,
      positionUpdatedAt: fresh.position?.updatedAt ?? null,
    };
    try {
      const updated = await track(amendment.id, () =>
        api.send<AmendmentDto>(
          documentApi(
            `/amendments/${encodeURIComponent(amendment.id)}/position`,
          ),
          { method: "PUT", body },
        ),
      );
      upsertAmendment(updated);
      const code = updated.code ?? label(updated.id);
      const incorporated =
        isSessionIncorporated(updated) && !isSessionIncorporated(fresh);
      const reopened =
        isSessionIncorporated(fresh) && updated.status === "submitted";
      toast.add({
        id: `session-position-${updated.id}`,
        title: incorporated
          ? t("session.toasts.incorporated", { code })
          : reopened
            ? t("session.toasts.unincorporated", { code })
            : t("amendment.position.saved"),
        color: "success",
        icon: "i-lucide-check",
      });
      // Incorporated like any approval: offer to lapse what it leaves
      // without object and flag what collides with it in the text.
      if (incorporated) offerLapses(updated, null);
      return updated;
    } catch (error) {
      api.notifyError(error, "amendment.position.saveFailed");
      onConflict(error);
      return null;
    }
  }

  // Admission ---------------------------------------------------------------------

  async function decideAdmission(body: AdmissionBody): Promise<boolean> {
    try {
      const result = await track("admission", () =>
        api.send<AmendmentAdmissionDto>(documentApi("/amendments/admission"), {
          body: body.vote
            ? { ...body, vote: withSeenHeadcount(body.vote) }
            : body,
        }),
      );
      refreshUnlessLive(refreshAmendments);
      const count = result.amendmentIds.length;
      const reversed = result.admission !== body.decision;
      const opposite: SessionAdmissionDecision =
        result.admission === "admitted" ? "inadmissible" : "admitted";
      toast.add({
        title: reversed
          ? t("session.toasts.admissionVoteFailed")
          : result.admission === "admitted"
            ? t("session.toasts.admitted", { count }, count)
            : t("session.toasts.inadmissible", { count }, count),
        color: reversed ? "warning" : "success",
        icon: reversed ? "i-lucide-triangle-alert" : "i-lucide-check",
        // A mistaken decision is corrected with a new, recorded one.
        duration: UNDO_TOAST_DURATION_MS,
        actions: [
          {
            label: t("session.actions.undo"),
            color: "neutral",
            variant: "outline",
            onClick: () => {
              openAdmission(result.amendmentIds, opposite);
            },
          },
        ],
      });
      // What depended on those declared inadmissible may lapse (SES-14).
      if (result.admission === "inadmissible") {
        offerInadmissionLapses(result.amendmentIds);
      }
      // A decision vote is put on the projection by the server.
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
      api.notifyError(error, "session.errors.admission");
      onConflict(error);
      return false;
    }
  }

  // Validation by the Secretaría ----------------------------------------------------

  /**
   * Validates presented amendments and makes them public at once (the Mesa
   * is in session: there is no reason to keep them private). On-time ones
   * are admitted with it; late ones move to the admission group. The page
   * focus follows the first of them to its new place in the queue, since
   * the button that was pressed leaves with its card.
   */
  async function validateAmendments(ids: string[]): Promise<boolean> {
    const forDocument = documentId.value;
    const targets = sessionValidationIds(amendments.value, ids);
    if (!forDocument || targets.length === 0) return false;
    const body: ValidateAmendmentsBody = {
      amendmentIds: targets,
      publish: true,
    };
    try {
      const dto = await track(
        targets.length === 1 ? targets[0]! : "validate",
        () =>
          api.send<DocumentAmendmentsDto>(documentApi("/amendments/validate"), {
            body,
          }),
      );
      storeAmendments(dto, forDocument);
      focusCard(targets[0]!);
      const count = targets.length;
      const late = dto.amendments.filter(
        (amendment) =>
          targets.includes(amendment.id) &&
          isSessionPendingAdmission(amendment),
      ).length;
      toast.add({
        id: `session-validated-${targets.join("-")}`,
        title: t("session.toasts.validated", { count }, count),
        description:
          late > 0
            ? t("session.toasts.validatedLate", { count: late }, late)
            : undefined,
        color: "success",
        icon: "i-lucide-badge-check",
      });
      return true;
    } catch (error) {
      api.notifyError(error, "session.errors.validate");
      onConflict(error);
      return false;
    }
  }

  /** Makes validated amendments visible to the whole assembly. */
  async function publishAmendments(ids: string[]): Promise<boolean> {
    const forDocument = documentId.value;
    const targets = ids.filter((id) => {
      const amendment = byId.value.get(id);
      return amendment ? isSessionPublishable(amendment) : false;
    });
    if (!forDocument || targets.length === 0) return false;
    const body: PublishAmendmentsBody = { amendmentIds: targets };
    try {
      const dto = await track(
        targets.length === 1 ? targets[0]! : "publish",
        () =>
          api.send<DocumentAmendmentsDto>(documentApi("/amendments/publish"), {
            body,
          }),
      );
      storeAmendments(dto, forDocument);
      const count = targets.length;
      toast.add({
        id: `session-published-${targets.join("-")}`,
        title: t("session.toasts.published", { count }, count),
        color: "success",
        icon: "i-lucide-eye",
      });
      return true;
    } catch (error) {
      api.notifyError(error, "session.errors.publish");
      onConflict(error);
      return false;
    }
  }

  // Relations ---------------------------------------------------------------------

  async function createRelation(body: RelationBody): Promise<boolean> {
    // A relation carries no document id: remember which document it is for.
    const forDocument = documentId.value;
    try {
      const relation = await track("relation", () =>
        api.send<RelationDto>(documentApi("/amendments/relations"), { body }),
      );
      const current = amendmentsDto.value;
      if (current && documentId.value === forDocument) {
        storeAmendmentList({
          ...current,
          relations: [...current.relations, relation],
        });
      }
      toast.add({
        title: t("session.toasts.relationCreated"),
        color: "success",
        icon: "i-lucide-link",
      });
      return true;
    } catch (error) {
      api.notifyError(error, "session.errors.relation");
      onConflict(error);
      return false;
    }
  }

  async function deleteRelation(id: string): Promise<boolean> {
    const forDocument = documentId.value;
    try {
      await track(`relation-${id}`, () =>
        api.send(
          documentApi(`/amendments/relations/${encodeURIComponent(id)}`),
          {
            method: "DELETE",
          },
        ),
      );
      const current = amendmentsDto.value;
      if (current && documentId.value === forDocument) {
        storeAmendmentList({
          ...current,
          relations: current.relations.filter((relation) => relation.id !== id),
        });
      }
      return true;
    } catch (error) {
      api.notifyError(error, "session.errors.relation");
      onConflict(error);
      return false;
    }
  }

  // Transactionals ----------------------------------------------------------------

  async function createTransactional(
    body: TransactionalBody,
  ): Promise<AmendmentDto | null> {
    try {
      const created = await track("transactional", () =>
        api.send<AmendmentDto>(documentApi("/amendments/transactional"), {
          body,
        }),
      );
      upsertAmendment(created);
      toast.add({
        title: t("session.toasts.transactionalCreated", {
          code: created.code ?? "",
        }),
        color: "success",
        icon: "i-lucide-git-merge",
      });
      return created;
    } catch (error) {
      api.notifyError(error, "session.errors.transactional");
      onConflict(error);
      return null;
    }
  }

  async function recordAcceptance(
    amendmentId: string,
    memberId: string,
    decision: "accepted" | "rejected",
  ): Promise<AmendmentDto | null> {
    try {
      const updated = await track(`acceptance-${amendmentId}-${memberId}`, () =>
        api.send<AmendmentDto>(
          documentApi(
            `/amendments/${encodeURIComponent(amendmentId)}/acceptance`,
          ),
          { body: { decision, memberId } },
        ),
      );
      upsertAmendment(updated);
      // The last acceptance replaces the sources (they become transacted)
      // and a rejection closes it: the rest of the list changes too, which
      // the change's own live event reads again.
      refreshUnlessLive(refreshAmendments);
      return updated;
    } catch (error) {
      api.notifyError(error, "session.errors.acceptance");
      onConflict(error);
      return null;
    }
  }

  return {
    setPosition,
    decideAdmission,
    validateAmendments,
    publishAmendments,
    createRelation,
    deleteRelation,
    createTransactional,
    recordAcceptance,
  };
}

export type ConsoleAmendments = ReturnType<typeof useConsoleAmendments>;
