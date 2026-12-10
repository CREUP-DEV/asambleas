/**
 * The answers of a transactional's parties, as `AmendmentAcceptances` (the
 * transactional's own detail) and `TransactionalAuthorAnswer` (the card on
 * the amendment it would replace) ask for them (UXM-9). A party's answer
 * cannot be taken back without the Mesa, so:
 * - a rejection always asks first: it closes the transactional for everyone;
 * - an acceptance that completes a validated one asks first, the party's own
 *   as much as the one the Mesa records: it replaces the amendments it
 *   groups («Es la última respuesta que falta…»);
 * - on the transactional's own detail, any other acceptance acts at once:
 *   its text is right above the buttons. The card on the amendment, which
 *   does not show that text, always asks first and shows it then.
 */

import type { AcceptanceBody, AcceptanceDto } from "~~/shared/types/api";

export type TransactionalAnswer = AcceptanceBody["decision"];

/** A translation key with its parameters, so this module stays pure. */
export interface TransactionalAnswerText {
  key: string;
  params?: Record<string, string>;
}

/**
 * Whether this party's acceptance is the last one a validated transactional
 * waits for: recording it replaces the amendments it groups.
 */
export function transactionalAcceptanceCompletes(
  transactional: {
    validatedAt: string | null;
    acceptances: readonly AcceptanceDto[];
  },
  memberId: string,
): boolean {
  return (
    transactional.validatedAt !== null &&
    transactional.acceptances.every(
      (party) => party.member.id === memberId || party.decision === "accepted",
    )
  );
}

/**
 * Whether the answer on the transactional's own detail asks first: any
 * rejection, and any acceptance that completes it, own or recorded by the
 * Mesa (UXM-9).
 */
export function transactionalAnswerAsksFirst(
  decision: TransactionalAnswer,
  completes: boolean,
): boolean {
  return decision === "rejected" || completes;
}

/**
 * What the confirmation of an acceptance says, and its button: the one that
 * completes it says what it replaces («Es la última respuesta que falta: T2
 * sustituirá a 12 · UGR1…»), with «Aceptar y sustituir» for the party itself
 * and «Registrar la aceptación» for the Mesa; any other (only the card on
 * the amendment asks then) says the answer cannot be changed afterwards.
 */
export function transactionalAcceptConfirm(
  own: boolean,
  completes: boolean,
  code: string,
  sourceCodes: string,
): { text: TransactionalAnswerText; confirm: TransactionalAnswerText } {
  if (completes) {
    return {
      text: {
        key: "session.acceptance.confirmComplete.description",
        params: { code, codes: sourceCodes },
      },
      confirm: {
        key: own
          ? "amendment.acceptances.acceptReplace"
          : "session.acceptance.confirmComplete.confirm",
      },
    };
  }
  return {
    text: { key: "transactional.answer.acceptConfirm" },
    confirm: { key: "amendment.acceptances.accept" },
  };
}

/**
 * The codes of the amendments it groups, as shown ("12 · UGR1, 14 · UM1"):
 * through `labelOf` when given, else the code of a source the viewer sees;
 * one neither gives is left out.
 */
export function transactionalSourceCodes(
  sourceIds: readonly string[],
  labelOf: ((id: string) => string) | undefined,
  sources: readonly { id: string; code: string | null }[] = [],
): string {
  return sourceIds
    .map(
      (id) =>
        labelOf?.(id) ??
        sources.find((source) => source.id === id)?.code ??
        null,
    )
    .filter((code): code is string => Boolean(code))
    .join(", ");
}
