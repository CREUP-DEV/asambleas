/**
 * What the answer buttons of an inclusion proposed on a transactional say
 * (RevisionPanel, M-147/E-156), as AmendmentAcceptances does for the
 * transactional itself: a party answering for itself reads «Aceptar» and
 * «Rechazar»; the Mesa recording a party's answer given in the room reads
 * «Registrar que CEUM la acepta». An answer that cannot be taken back asks
 * first, as on the transactional (UXM-9): a rejection, which closes the
 * inclusion for every party, and the acceptance that completes one the Mesa
 * or the Secretaría proposed, which applies it at once, the party's own
 * («Aceptar y aplicar») as much as the one the Mesa records. Any other
 * acceptance acts at once: the new text is right above the buttons, and a
 * member's inclusion still waits for the Secretaría.
 */

import type { AcceptanceDto } from "~~/shared/types/api";

export type RevisionAnswer = "accepted" | "rejected";

/** A translation key with its parameters, so this module stays pure. */
export interface RevisionAnswerText {
  key: string;
  params?: Record<string, string>;
}

/** The answer being confirmed in line: whose, and which. */
export interface RevisionConfirming {
  memberId: string;
  decision: RevisionAnswer;
}

/** The answer button's label. */
export function revisionAnswerLabel(
  own: boolean,
  decision: RevisionAnswer,
  acronym: string,
): RevisionAnswerText {
  if (own) {
    return {
      key:
        decision === "accepted"
          ? "amendment.acceptances.accept"
          : "amendment.acceptances.reject",
    };
  }
  return {
    key:
      decision === "accepted"
        ? "amendment.acceptances.recordAcceptFor"
        : "amendment.acceptances.recordRejectFor",
    params: { member: acronym },
  };
}

/**
 * Whether this party's acceptance is the last one an inclusion the Mesa or
 * the Secretaría proposed waits for: recording it applies the inclusion at
 * once (a member's waits for the Secretaría's validation instead).
 */
export function revisionAnswerCompletes(
  revision: { staffProposed: boolean; acceptances: readonly AcceptanceDto[] },
  memberId: string,
): boolean {
  return (
    revision.staffProposed &&
    revision.acceptances.every(
      (party) => party.member.id === memberId || party.decision === "accepted",
    )
  );
}

/**
 * Whether the answer asks first: any rejection, and the acceptance that
 * completes it (revisionAnswerCompletes), own or recorded by the Mesa.
 */
export function revisionAnswerAsksFirst(
  decision: RevisionAnswer,
  completes: boolean,
): boolean {
  return decision === "rejected" || completes;
}

/**
 * What the confirmation of an answer says, and its button. Only the
 * acceptance that completes it asks, so an acceptance's says it applies it
 * at once: «Aceptar y aplicar» for the party itself, «Registrar la
 * aceptación» for the Mesa.
 */
export function revisionAnswerConfirm(
  own: boolean,
  decision: RevisionAnswer,
  acronym: string,
): { text: RevisionAnswerText; confirm: RevisionAnswerText } {
  if (decision === "accepted" && own) {
    return {
      text: { key: "transactional.revision.completeConfirm" },
      confirm: { key: "transactional.revision.acceptApply" },
    };
  }
  if (decision === "accepted") {
    return {
      text: {
        key: "transactional.revision.recordCompleteConfirm",
        params: { member: acronym },
      },
      confirm: { key: "session.acceptance.confirmComplete.confirm" },
    };
  }
  return own
    ? {
        text: { key: "transactional.revision.rejectConfirm" },
        confirm: { key: "amendment.acceptances.reject" },
      }
    : {
        text: {
          key: "transactional.revision.recordRejectConfirm",
          params: { member: acronym },
        },
        confirm: { key: "session.acceptance.confirmReject.confirm" },
      };
}

/**
 * The confirmation still on screen: only while its party has not answered
 * yet and the reader may still record that answer. Once the party answers
 * elsewhere (its own device, another Mesa member, a refetch after a 409),
 * the confirmation is gone and nothing else stays disabled by it.
 */
export function revisionConfirmingOpen(
  confirming: RevisionConfirming | null,
  acceptances: readonly AcceptanceDto[],
  answerable: (memberId: string) => boolean,
): RevisionConfirming | null {
  if (!confirming) return null;
  const party = acceptances.find(
    (entry) => entry.member.id === confirming.memberId,
  );
  return party?.decision === "pending" && answerable(confirming.memberId)
    ? confirming
    : null;
}
