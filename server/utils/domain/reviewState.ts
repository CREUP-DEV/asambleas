import type {
  AcceptanceDecision,
  AcceptanceRole,
  AcceptedAmendmentRule,
  AdmissionStatus,
  AmendmentKind,
  AmendmentStatus,
  ApprovalMethod,
  DocumentStatus,
  ProponentPosition,
} from "~~/shared/constants/domain";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import type { AmendmentReviewState } from "~~/shared/types/api";
import { amendmentCodeSeq } from "~~/shared/utils/amendmentCode";
import { isPastDeadline } from "~~/shared/utils/calendar";
import {
  alwaysPublishedOnValidation,
  amendmentRule,
  answerableAfterDecision,
  rejectedByAnswer,
} from "~~/shared/utils/positions";

/**
 * Pure rules of the Secretaría's review (docs/design.md, "Validation by the
 * Secretaría and documentation tracking") and of the amendment flow
 * ("Reviewing amendments, transactionals and the session"), shared by the
 * amendment endpoints, the validation inbox and the home page. No database
 * access here.
 */

export interface AmendmentReviewFields {
  status: AmendmentStatus;
  validatedAt: Date | null;
  publishedAt: Date | null;
  correctionRequestedAt: Date | null;
  /**
   * For a transactional, the answer of the main authors of the amendments
   * it would replace (authorsApproval). Null or absent for other kinds.
   */
  authorsApproval?: AcceptanceDecision | null;
}

/**
 * The answer of the main authors of the amendments a transactional would
 * replace, from its acceptance rows: "rejected" as soon as one rejected it,
 * "accepted" once every one accepted (or when there is nobody to ask), and
 * "pending" otherwise. Only rows with the role "author" count: rows with the
 * role "proponent" come from the earlier rule, when the document's presenter
 * approved transactionals, and are ignored. Null for other kinds.
 */
export function authorsApproval(amendment: {
  kind: AmendmentKind;
  acceptances: { role: AcceptanceRole; decision: AcceptanceDecision }[];
}): AcceptanceDecision | null {
  if (amendment.kind !== "transactional") return null;
  const parties = amendment.acceptances.filter(
    (acceptance) => acceptance.role === "author",
  );
  if (parties.some((party) => party.decision === "rejected")) return "rejected";
  return parties.every((party) => party.decision === "accepted")
    ? "accepted"
    : "pending";
}

/**
 * The main author of an amendment: the presenting member stored with it
 * (meta.presentingMemberId) while it is still one of its authors, the only
 * author otherwise, or the first by id for older rows with several authors
 * and none stored. Null when it has no authors (a transactional the Mesa
 * drafted for nobody in particular).
 */
export function mainAuthorOf(
  authorIds: readonly string[],
  presentingMemberId: string | null | undefined,
): string | null {
  if (presentingMemberId && authorIds.includes(presentingMemberId)) {
    return presentingMemberId;
  }
  return [...authorIds].sort()[0] ?? null;
}

/**
 * The main author chosen for a set of authors:
 * - the one requested, which must be one of them ("not_author");
 * - the only author when there is one;
 * - `current` (the stored main author of a draft being edited) while it is
 *   still one of them;
 * - otherwise "required": with several authors someone has to be named.
 * Null when there are no authors and none was requested.
 */
export function pickMainAuthor(
  authorIds: readonly string[],
  requested: string | null | undefined,
  current?: string | null,
): string | null | "not_author" | "required" {
  if (requested)
    return authorIds.includes(requested) ? requested : "not_author";
  if (authorIds.length === 0) return null;
  if (authorIds.length === 1) return authorIds[0]!;
  if (current && authorIds.includes(current)) return current;
  return "required";
}

/** Messages for the errors of pickMainAuthor. */
export const MAIN_AUTHOR_MESSAGES = {
  not_author: "El autor principal tiene que ser uno de los autores",
  required: "Indica quién es el autor principal de la enmienda",
} as const;

/**
 * Where an amendment stands for its authors and the Secretaría
 * (AmendmentReviewState). A draft is "correction_requested" only when the
 * Secretaría sent it back; a draft never presented has no review state.
 * A transactional proposed by a member waits for the main authors of the
 * amendments it would replace ("pending_authors") before the Secretaría
 * checks it.
 * An amendment settled before the Secretaría got to it (withdrawn, lapsed or
 * inadmissible without validation, or withdrawn after a private validation)
 * waits for nothing, so it has no review state either.
 */
export function amendmentReviewState(
  row: AmendmentReviewFields,
): AmendmentReviewState | null {
  if (row.status === "draft") {
    return row.correctionRequestedAt ? "correction_requested" : null;
  }
  if (row.publishedAt) return "published";
  if (awaitsAuthors(row)) return "pending_authors";
  if (awaitsValidation(row)) return "pending_validation";
  if (awaitsPublication(row)) return "validated";
  return null;
}

/**
 * A transactional presented by a member that the main authors of the
 * amendments it would replace have not all accepted: the Secretaría does not
 * check it until they do. A rejection closes it (withdrawn), so in practice
 * it waits for answers still pending. One the Mesa presents is validated at
 * once, so it never waits here (its authors answer in the room).
 */
export function awaitsAuthors(
  row: Pick<
    AmendmentReviewFields,
    "status" | "validatedAt" | "authorsApproval"
  >,
): boolean {
  return (
    row.status === "submitted" &&
    row.validatedAt === null &&
    (row.authorsApproval === "pending" || row.authorsApproval === "rejected")
  );
}

/**
 * Presented and not checked yet: the Secretaría validates it or asks for a
 * correction. A transactional still waiting for its main authors
 * (awaitsAuthors) is not its turn yet.
 */
export function awaitsValidation(
  row: Pick<
    AmendmentReviewFields,
    "status" | "validatedAt" | "authorsApproval"
  >,
): boolean {
  return (
    row.status === "submitted" &&
    row.validatedAt === null &&
    !awaitsAuthors(row)
  );
}

/**
 * Whether a transactional replaces the amendments it groups now: validated
 * by the Secretaría (or presented by the Mesa) and accepted by every main
 * author, whichever comes last. From then on those amendments are
 * `transacted` and it follows the normal flow.
 */
export function replacesSources(row: {
  kind: AmendmentKind;
  status: AmendmentStatus;
  validatedAt: Date | null;
  authorsApproval: AcceptanceDecision | null;
}): boolean {
  return (
    row.kind === "transactional" &&
    row.status === "submitted" &&
    row.validatedAt !== null &&
    row.authorsApproval === "accepted"
  );
}

/**
 * Presented after its deadline and validated by the Secretaría, published
 * or not, while the assembly has not decided whether to treat it
 * (admission still pending): the Secretaría or the Mesa records that
 * decision (POST .../amendments/admission).
 */
export function awaitsAssemblyDecision(row: {
  status: AmendmentStatus;
  late: boolean;
  admission: AdmissionStatus;
  validatedAt: Date | null;
}): boolean {
  return (
    row.late &&
    row.admission === "pending" &&
    row.status === "submitted" &&
    row.validatedAt !== null
  );
}

/**
 * Statuses that need no publication to be followed: a withdrawn or
 * inadmissible amendment that nobody else saw can stay private. They can
 * still be published on purpose (isAmendmentPublishable).
 */
export const SETTLED_PRIVATE_STATUSES: readonly AmendmentStatus[] = [
  "draft",
  "withdrawn",
  "inadmissible",
];

/**
 * Validated, not visible to everyone yet, and still relevant to the debate.
 * The validation inbox lists these as "to publish", except the late ones
 * still waiting for the assembly's decision (awaitsAssemblyDecision), which
 * it lists with the late ones; the home page counts them the same way.
 */
export function awaitsPublication(
  row: Pick<AmendmentReviewFields, "status" | "validatedAt" | "publishedAt">,
): boolean {
  return (
    row.validatedAt !== null &&
    row.publishedAt === null &&
    !SETTLED_PRIVATE_STATUSES.includes(row.status)
  );
}

/**
 * Why the Secretaría may not take back the validation of an amendment
 * (undo it, or send the amendment back for a correction), or null when it
 * may: it must be validated, published or not, and still undecided. A
 * transactional never goes back (validating it published it, and once
 * accepted it replaced what it groups): it is withdrawn or turned down. A
 * late amendment the assembly already admitted stays: the Mesa may declare
 * it not admitted instead. The caller also refuses one the Mesa has on
 * screen or one a pending transactional builds on (reopenValidationBlocker
 * in amendments.ts).
 */
export function validationReopenBlocker(
  row: Pick<AmendmentReviewFields, "status" | "validatedAt"> & {
    kind: AmendmentKind;
    late: boolean;
    admission: AdmissionStatus;
  },
): string | null {
  if (row.status !== "submitted" || row.validatedAt === null) {
    return "Solo se puede deshacer la validación de una enmienda validada y sin decidir";
  }
  if (row.kind === "transactional") {
    return "Una transaccional no vuelve a revisión: se retira o se rechaza";
  }
  if (row.late && row.admission === "admitted") {
    return "La asamblea ya decidió tratarla: la Mesa puede declararla no admitida";
  }
  return null;
}

/**
 * Which amendments the Secretaría may declare not admitted while reviewing
 * them, instead of sending them back for a correction (user's decision of
 * 2026-11-19: «¿Puede corregirla?» «No»), and on which footing, or null when
 * it may not:
 * - "unvalidated": presented and waiting for its check (awaitsValidation;
 *   never a transactional still waiting for its main authors), late or not;
 * - "validated": validated and still reopenable (validationReopenBlocker:
 *   undecided, not a transactional), except a late one: once validated, the
 *   assembly decides whether to treat it («No tratarla»);
 * - "returned": a draft it already sent back for a correction
 *   (correctionRequestedAt), so one returned by mistake can be closed.
 * The caller also refuses a validated one the Mesa has on screen or a
 * transactional groups (assertValidationReopenable), and anything once the
 * document's final vote is recorded.
 */
export function reviewInadmissionCase(
  row: Pick<
    AmendmentReviewFields,
    "status" | "validatedAt" | "correctionRequestedAt" | "authorsApproval"
  > & {
    kind: AmendmentKind;
    late: boolean;
    admission: AdmissionStatus;
  },
): "unvalidated" | "validated" | "returned" | null {
  if (row.status === "draft") {
    return row.correctionRequestedAt !== null ? "returned" : null;
  }
  if (awaitsValidation(row)) return "unvalidated";
  if (row.late || row.validatedAt === null) return null;
  return validationReopenBlocker(row) === null ? "validated" : null;
}

/** The 409 when reviewInadmissionCase refuses. */
export const REVIEW_INADMISSION_MESSAGE =
  "Solo se puede declarar no admitida una enmienda presentada y sin decidir que la Secretaría está revisando, o una que ya devolvió para corregir";

/** POST .../amendments/publish accepts any validated, unpublished amendment past draft. */
export function isAmendmentPublishable(
  row: Pick<AmendmentReviewFields, "status" | "validatedAt" | "publishedAt">,
): boolean {
  return (
    row.status !== "draft" &&
    row.validatedAt !== null &&
    row.publishedAt === null
  );
}

/**
 * Whether a member still has to answer a transactional as one of its
 * parties (the main author of an amendment it groups): it is presented and
 * undecided, that member's answer is pending, everything it groups is still
 * open (`sourcesOpen`: once one is settled or replaced by another
 * transactional it is closed, or can no longer go through) and the
 * document is not voted. Drives `can.accept` and the home page's
 * acceptances (MeWorkDto.acceptances).
 */
export function awaitsPartyAnswer(input: {
  status: AmendmentStatus;
  memberId: string | null;
  /** Rows with the role "author" (the parties). */
  parties: readonly { memberId: string; decision: AcceptanceDecision }[];
  sourcesOpen: boolean;
  voted: boolean;
}): boolean {
  return (
    input.status === "submitted" &&
    !input.voted &&
    input.sourcesOpen &&
    input.memberId !== null &&
    input.parties.some(
      (party) =>
        party.memberId === input.memberId && party.decision === "pending",
    )
  );
}

/**
 * Whether the Secretaría's validation publishes an amendment: as it chose
 * (`requested`), except a transactional and a formal one, which always are.
 * Validating a transactional makes it replace published amendments, so it
 * cannot stay private: delegates would see the originals replaced by
 * nothing. A formal one goes into the text as soon as it is validated
 * (user's decision of 2026-11-20: accepted by itself and incorporated,
 * amendmentRule), so everyone reads it at once.
 */
export function publishOnValidation(
  row: { kind: AmendmentKind },
  requested: boolean,
): boolean {
  return requested || alwaysPublishedOnValidation(row.kind);
}

/**
 * Admission set by the Secretaría's validation: an on-time amendment is
 * admitted at once, a late one keeps waiting for the Mesa's decision.
 */
export function admissionOnValidation(row: {
  late: boolean;
  admission: AdmissionStatus;
}): AdmissionStatus {
  return row.late ? row.admission : "admitted";
}

/**
 * Whether an admission decision has to wait for the Secretaría. The Mesa
 * decides on the admission of late amendments; an on-time amendment is
 * admitted by the Secretaría's validation, so admitting one that was never
 * validated would skip that check. A vote can end either way (a failed vote
 * to declare it inadmissible admits it), so no vote is taken on one either.
 * Declaring it inadmissible directly and re-admitting an inadmissible one
 * are not affected.
 */
export function admissionNeedsValidation(
  row: { status: string; late: boolean; validatedAt: Date | null },
  decision: "admitted" | "inadmissible",
  byVote: boolean,
): boolean {
  return (
    (decision === "admitted" || byVote) &&
    row.status === "submitted" &&
    !row.late &&
    row.validatedAt === null
  );
}

/**
 * A late amendment the Secretaría validated while the assembly has not
 * decided whether to treat it (admission pending; an on-time amendment is
 * admitted by its validation). It may be a parent of a transactional (user's
 * decision of 2026-11-19), linked but never replaced before that decision:
 * admitted, the transactional replaces it (decideAmendmentAdmission);
 * not admitted, it leaves the transactional, which lapses if nothing else
 * is left (inadmissibleSourcePlan).
 */
export function isPendingLateSource(row: {
  status: AmendmentStatus;
  admission: AdmissionStatus;
  validatedAt: Date | null;
  decidedAt: Date | null;
}): boolean {
  return (
    row.status === "submitted" &&
    !row.decidedAt &&
    row.admission === "pending" &&
    row.validatedAt !== null
  );
}

/**
 * Why an amendment cannot be a parent of a transactional, or null when it
 * can: presented and undecided, and admitted or, late, still waiting for
 * the assembly's decision (isPendingLateSource). Under the Secretaría's
 * validation the usual reason is an amendment still waiting for it.
 */
export function unopenSourceReason(row: {
  status: AmendmentStatus;
  admission: AdmissionStatus;
  validatedAt: Date | null;
  decidedAt: Date | null;
}): "not_validated" | "decided" | null {
  if (row.status === "submitted" && !row.decidedAt) {
    if (row.admission === "admitted") return null;
    if (row.admission === "pending") {
      return row.validatedAt === null ? "not_validated" : null;
    }
  }
  return "decided";
}

/** Messages for unopenSourceReason, in the order a reader should fix them. */
export const UNOPEN_SOURCE_MESSAGES: Record<
  NonNullable<ReturnType<typeof unopenSourceReason>>,
  string
> = {
  not_validated:
    "Alguna de las enmiendas que agrupa todavía no está validada por la Secretaría",
  decided: "Alguna de las enmiendas de origen ya está decidida",
};

/**
 * The message for a set of sources that are not all open, or null when they
 * all are. The most actionable reason wins: waiting for the Secretaría, then
 * for the Mesa, then already decided.
 */
export function unopenSourcesMessage(
  rows: Parameters<typeof unopenSourceReason>[0][],
): string | null {
  const reasons = new Set(rows.map(unopenSourceReason));
  for (const reason of ["not_validated", "decided"] as const) {
    if (reasons.has(reason)) return UNOPEN_SOURCE_MESSAGES[reason];
  }
  return null;
}

/**
 * Why an amendment cannot be a direct source of a new transactional, or
 * null when it can: on top of being open (unopenSourceReason), it must be
 * published, since a transactional builds on what everyone can read
 * (an amendment a transactional groups never goes back to review, so the
 * check holds once passed: assertValidationReopenable), and a
 * transactional must already have replaced what it groups (its main authors
 * accepted it), or its originals would survive next to the new one.
 */
export function transactionalSourceReason(row: {
  status: AmendmentStatus;
  admission: AdmissionStatus;
  validatedAt: Date | null;
  decidedAt: Date | null;
  publishedAt: Date | null;
  authorsApproval?: AcceptanceDecision | null;
}): "not_validated" | "awaits_authors" | "not_published" | "decided" | null {
  const reason = unopenSourceReason(row);
  if (reason) return reason;
  if (row.authorsApproval === "pending" || row.authorsApproval === "rejected") {
    return "awaits_authors";
  }
  return row.publishedAt ? null : "not_published";
}

/** Messages for transactionalSourceReason. */
export const TRANSACTIONAL_SOURCE_MESSAGES: Record<
  NonNullable<ReturnType<typeof transactionalSourceReason>>,
  string
> = {
  ...UNOPEN_SOURCE_MESSAGES,
  awaits_authors:
    "Alguna de las enmiendas que agrupa es una transaccional que sus autores principales todavía no han aceptado",
  not_published:
    "Alguna de las enmiendas que agrupa todavía no está publicada por la Secretaría",
};

/**
 * The message for the direct sources of a new transactional that cannot all
 * be grouped, or null when they can. As in unopenSourcesMessage, the most
 * actionable reason wins.
 */
export function transactionalSourcesMessage(
  rows: Parameters<typeof transactionalSourceReason>[0][],
): string | null {
  const reasons = new Set(rows.map(transactionalSourceReason));
  for (const reason of [
    "not_validated",
    "awaits_authors",
    "not_published",
    "decided",
  ] as const) {
    if (reasons.has(reason)) return TRANSACTIONAL_SOURCE_MESSAGES[reason];
  }
  return null;
}

/**
 * Why the main presenter (or the Mesa for it) cannot answer an amendment
 * now, or null when it can (docs/design.md, "Amendment flow"): it must be
 * presented and undecided and validated by the Secretaría (one that came
 * late is answered before the assembly decides whether to treat it, user's
 * decision of 2026-11-17: positionEffect incorporates it only once
 * admitted); a transactional must also be accepted by
 * every main author of what it replaces; and the main presenter must see
 * it (user's decision of 2026-11-17): once published, or as soon as it is
 * validated when an office of the CEA presents the document, since the
 * CEA's accounts read validated amendments (`presenterSeesValidated`,
 * seesValidatedAmendments). Under the
 * "incorporate" rule an amendment the presenter's acceptance approved
 * (approval method "proponent") can still be answered: changing the answer
 * reopens it. One the assembly approved otherwise (by a vote, by assent,
 * or as a formal one: answerableAfterDecision) can still be answered while
 * the main presenter reads it (user's decision of 2026-11-19): the answer
 * is recorded and the approval stays (positionEffect). A rejected,
 * withdrawn, lapsed, transacted or inadmissible one is "decided". Once the
 * document's final vote is recorded (`voted`) no answer changes any more.
 */
export function positionBlocker(
  row: {
    status: AmendmentStatus;
    admission: AdmissionStatus;
    validatedAt: Date | null;
    publishedAt: Date | null;
    approvalMethod: ApprovalMethod | null;
    /**
     * With its vote (`outcomeVoteId`), to tell a formal amendment the
     * presenter's rejection closed (rejectedByAnswer): still answered.
     */
    kind?: AmendmentKind;
    outcomeVoteId?: string | null;
    authorsApproval?: AcceptanceDecision | null;
    /**
     * The document's main presenter reads it once validated, before it is
     * published: an office of the CEA (answersOnValidation).
     */
    presenterSeesValidated?: boolean;
  },
  rule: AcceptedAmendmentRule,
  voted = false,
):
  | "voted"
  | "decided"
  | "not_validated"
  | "awaits_authors"
  | "not_published"
  | null {
  if (voted) return "voted";
  if (
    row.kind !== undefined &&
    row.outcomeVoteId !== undefined &&
    rejectedByAnswer(
      { kind: row.kind, status: row.status },
      row.outcomeVoteId !== null,
    )
  ) {
    return null;
  }
  if (
    amendmentRule(row.kind, rule) === "incorporate" &&
    row.status === "approved" &&
    row.approvalMethod === "proponent"
  ) {
    return null;
  }
  if (answerableAfterDecision(row)) {
    // Approved: nothing waits for the Secretaría any more, only whether the
    // main presenter reads it (published, or validated for an office of the
    // CEA). Never "on its way": it is decided.
    const seen =
      row.publishedAt !== null ||
      (Boolean(row.presenterSeesValidated) && row.validatedAt !== null);
    return seen ? null : "decided";
  }
  if (row.status !== "submitted") return "decided";
  // Admitted by the Mesa before the Secretaría validated it, published at
  // once, it is answered as before; otherwise the Secretaría validates first.
  if (row.validatedAt === null && row.admission !== "admitted") {
    return "not_validated";
  }
  if (row.authorsApproval === "pending" || row.authorsApproval === "rejected") {
    return "awaits_authors";
  }
  if (row.publishedAt !== null) return null;
  return row.presenterSeesValidated && row.validatedAt !== null
    ? null
    : "not_published";
}

/** Messages for positionBlocker. */
export const POSITION_BLOCKER_MESSAGES: Record<
  NonNullable<ReturnType<typeof positionBlocker>>,
  string
> = {
  voted: "El documento ya se ha votado: las respuestas ya no se pueden cambiar",
  decided: "Esta enmienda ya está decidida",
  not_validated:
    "La Secretaría todavía no ha validado esta enmienda: podrás responderla cuando lo haga",
  awaits_authors:
    "Los autores principales de las enmiendas que sustituye todavía no han aceptado esta transaccional",
  not_published:
    "La Secretaría todavía no ha publicado esta enmienda: podrás responderla cuando lo haga",
};

/**
 * Who recorded the main presenter's answer (PositionDto.recordedBy): the
 * main presenter itself, the Mesa on its behalf, or nobody ("auto": a
 * formal amendment accepted by itself, shouldAutoAcceptPosition). The
 * amendment's latest `position_changed` event says it as it was when
 * recorded (`by`: "moderator" is the Mesa, "auto" the automatic answer), so
 * an answer keeps its author when the document later gets another main
 * presenter. With no such event, it falls back to comparing the member of
 * the user who recorded it (amendment_positions.decidedByUserId) with the
 * document's current main presenter. The row created as pending on
 * submission has nobody behind it, and neither has one whose user was
 * deleted: both count as the presenter's unless the event says otherwise.
 */
export function positionRecordedBy(input: {
  decidedByUserId: string | null;
  /** `by` of the amendment's latest position_changed event, if any. */
  recordedAs?: unknown;
  /** The member the recording user acts for, null or unknown when none. */
  recorderMemberId: string | null | undefined;
  mainPresenterId: string | null;
}): "presenter" | "mesa" | "auto" {
  if (input.recordedAs === "auto") return "auto";
  if (input.recordedAs === "moderator") return "mesa";
  if (input.recordedAs === "proponent") return "presenter";
  if (!input.decidedByUserId) return "presenter";
  return input.recorderMemberId &&
    input.recorderMemberId === input.mainPresenterId
    ? "presenter"
    : "mesa";
}

/**
 * Who recorded an answer on the main presenter's behalf
 * (PositionDto.recorder), by the role of the account that did: the
 * Secretaría or the Presidencia, which hold every permission, and the Mesa
 * for anyone else (`session:moderate`). Null when nobody answered for it.
 */
export function positionRecorder(
  recordedBy: "presenter" | "mesa" | "auto",
  recorderRole: string | null | undefined,
): "mesa" | "secretaria" | "presidencia" | null {
  if (recordedBy !== "mesa") return null;
  if (recorderRole === SYSTEM_ROLES.SECRETARIA) return "secretaria";
  if (recorderRole === SYSTEM_ROLES.PRESIDENCIA) return "presidencia";
  return "mesa";
}

/**
 * What a new answer of the main presenter does to the amendment, beyond
 * recording it. Under the "incorporate" rule, accepting an undecided
 * amendment approves it at once (approval method "proponent") and moving an
 * amendment approved that way away from "accept" reopens it (back to
 * submitted). A late one the assembly has not admitted yet keeps the
 * acceptance and is approved when admitted (incorporateOnAdmission). Under
 * "vote" an acceptance never decides anything. A formal amendment always
 * follows "incorporate" (amendmentRule, user's decision of 2026-11-20):
 * accepted (by itself, as a rule) it goes into the text.
 * Under either rule, rejecting an admitted formal amendment, undecided or
 * incorporated by its acceptance, rejects it at once ("reject": not debated
 * by default; the Mesa may reopen it), and any other answer to one rejected
 * that way reopens it ("reopen_rejected", rejectedByAnswer), after which an
 * acceptance incorporates it. Moving any other amendment the acceptance
 * approved away from "accept" reopens it under either rule, so one that
 * stopped being formal under "vote" leaves the text too.
 */
export function positionEffect(
  row: {
    status: AmendmentStatus;
    approvalMethod: ApprovalMethod | null;
    admission: AdmissionStatus;
    /**
     * Its rule (amendmentRule) and, with `outcomeVoteId`, the formal ones'
     * own effects (above).
     */
    kind?: AmendmentKind;
    outcomeVoteId?: string | null;
  },
  position: ProponentPosition,
  rule: AcceptedAmendmentRule,
): "approve" | "reopen" | "reject" | "reopen_rejected" | null {
  const incorporated =
    row.status === "approved" && row.approvalMethod === "proponent";
  if (
    row.kind === "formal" &&
    row.admission === "admitted" &&
    (row.status === "submitted" || incorporated) &&
    position === "reject"
  ) {
    return "reject";
  }
  if (row.kind !== undefined && row.outcomeVoteId !== undefined) {
    if (
      rejectedByAnswer(
        { kind: row.kind, status: row.status },
        row.outcomeVoteId !== null,
      ) &&
      position !== "reject"
    ) {
      return "reopen_rejected";
    }
  }
  if (incorporated && position !== "accept") return "reopen";
  if (amendmentRule(row.kind, rule) !== "incorporate") return null;
  if (
    row.status === "submitted" &&
    row.admission === "admitted" &&
    position === "accept"
  ) {
    return "approve";
  }
  return null;
}

/**
 * Whether a formal amendment ("de forma") gets the main presenter's
 * acceptance by itself now: it is answerable (positionBlocker, with the
 * document's final vote as `voted`), still undecided (`submitted`: one the
 * acceptance already incorporated is answered) and nobody answered it yet
 * (no position row, or "pending"). Never a content amendment nor a
 * transactional: those wait for the presenter.
 */
export function shouldAutoAcceptPosition(
  row: Parameters<typeof positionBlocker>[0] & { kind: AmendmentKind },
  position: ProponentPosition | null,
  rule: AcceptedAmendmentRule,
  voted = false,
): boolean {
  return (
    row.kind === "formal" &&
    row.status === "submitted" &&
    (position === null || position === "pending") &&
    positionBlocker(row, rule, voted) === null
  );
}

/**
 * The presenter of the document whose own member presented this
 * transactional (user's decision of 2026-11-21), or null: the member stored
 * as its proposer (`meta.proposerMemberId`, set only when a member, never
 * the Mesa in session, presents it) when it is the document's main presenter
 * or a co-presenter now. Being named a co-author by someone else never
 * counts: only who presented it.
 */
export function proposingPresenterOf(input: {
  kind: AmendmentKind;
  proposerMemberId: string | null | undefined;
  presenterIds: readonly (string | null)[];
}): string | null {
  if (input.kind !== "transactional" || !input.proposerMemberId) return null;
  return input.presenterIds.includes(input.proposerMemberId)
    ? input.proposerMemberId
    : null;
}

/**
 * Whether a transactional a presenter of its document presented gets that
 * presenter's acceptance by itself now (user's decision of 2026-11-21: her
 * own proposal is her answer): it was presented by a presenter
 * (`proposingPresenterId`, proposingPresenterOf), it is answerable
 * (positionBlocker with its parties' answers, so never before every party
 * accepted it and the Secretaría validated it), undecided, unanswered (no
 * row, or "pending") and nobody ever answered it (`answeredBefore`: a
 * `position_changed` on record, so an answer someone set back to pending
 * stays so). Under "incorporate" it is not accepted while a parent still
 * awaits the assembly's admission (sourcesAwaitAdmission): that acceptance
 * would incorporate it, which waits for the admission.
 */
export function shouldAcceptProposedTransactional(
  row: Parameters<typeof positionBlocker>[0] & {
    kind: AmendmentKind;
    authorsApproval: AcceptanceDecision | null;
  },
  input: {
    proposingPresenterId: string | null;
    position: ProponentPosition | null;
    answeredBefore: boolean;
    sourcesAwaitAdmission: boolean;
  },
  rule: AcceptedAmendmentRule,
  voted = false,
): boolean {
  return (
    row.kind === "transactional" &&
    input.proposingPresenterId !== null &&
    row.status === "submitted" &&
    (input.position === null || input.position === "pending") &&
    !input.answeredBefore &&
    !(rule === "incorporate" && input.sourcesAwaitAdmission) &&
    positionBlocker(row, rule, voted) === null
  );
}

/**
 * What reclassifying an amendment does to the main presenter's answer, once
 * its kind is `to`:
 * - "accept": it became formal, is answerable and has no answer yet
 *   (shouldAutoAcceptPosition), so it is accepted by itself;
 * - "pending": it stopped being formal and its answer is still the
 *   automatic acceptance (`accept`, and the latest position_changed says
 *   `by: "auto"`), so it goes back to unanswered (which reopens it when
 *   that acceptance incorporated it, positionEffect);
 * - null: the answer stays, an answer given by hand above all.
 */
export function reclassifyPositionPlan(
  row: Parameters<typeof positionBlocker>[0],
  to: AmendmentKind,
  position: ProponentPosition | null,
  /** `by` of the amendment's latest position_changed event, if any. */
  recordedAs: unknown,
  rule: AcceptedAmendmentRule,
  voted = false,
): "accept" | "pending" | null {
  if (voted) return null;
  if (to === "formal") {
    return shouldAutoAcceptPosition({ ...row, kind: to }, position, rule)
      ? "accept"
      : null;
  }
  return position === "accept" &&
    recordedAs === "auto" &&
    positionBlocker(row, rule) === null
    ? "pending"
    : null;
}

/**
 * What reclassifying an amendment the main presenter accepted by hand does
 * to its place in the text, once its kind is `to` (reclassifyPositionPlan
 * left the answer as it is): made formal, undecided and admitted, it is
 * incorporated ("approve"), since a formal one always follows
 * "incorporate" (amendmentRule); made a content amendment while that
 * acceptance had incorporated it, under the "vote" rule it leaves the text
 * ("reopen"), back to undecided for the assembly. Null otherwise.
 */
export function reclassifyIncorporation(
  row: {
    status: AmendmentStatus;
    approvalMethod: ApprovalMethod | null;
    admission: AdmissionStatus;
  },
  to: AmendmentKind,
  position: ProponentPosition | null,
  rule: AcceptedAmendmentRule,
): "approve" | "reopen" | null {
  if (position !== "accept") return null;
  if (row.status === "approved" && row.approvalMethod === "proponent") {
    return amendmentRule(to, rule) === "incorporate" ? null : "reopen";
  }
  return positionEffect({ ...row, kind: to }, "accept", rule) === "approve"
    ? "approve"
    : null;
}

/**
 * What changing a document's rule for accepted amendments
 * (documents.acceptedAmendments) does to the amendments already answered,
 * so the rule always says what an accepted amendment is:
 * - to "incorporate": every undecided amendment the main presenter already
 *   accepted and that it could answer now (positionBlocker: published
 *   among the rest) is approved at once (approval method "proponent"), as
 *   if accepted under that rule. A transactional must have replaced its
 *   sources (`keepsSources`, only a transactional presented under the
 *   earlier rule, which the Mesa approves);
 * - to "vote": every amendment the presenter's acceptance approved goes
 *   back to undecided, keeping the answer, for the assembly to vote,
 *   except a formal one, which always follows "incorporate" (amendmentRule).
 * Ids in input order.
 */
export function acceptedRulePlan(
  rows: {
    id: string;
    kind: AmendmentKind;
    status: AmendmentStatus;
    admission: AdmissionStatus;
    validatedAt: Date | null;
    publishedAt: Date | null;
    approvalMethod: ApprovalMethod | null;
    authorsApproval: AcceptanceDecision | null;
    presenterSeesValidated?: boolean;
    /** The main presenter's answer, null when there is no position row. */
    position: ProponentPosition | null;
    keepsSources?: boolean;
  }[],
  rule: AcceptedAmendmentRule,
): { approve: string[]; reopen: string[] } {
  if (rule === "incorporate") {
    return {
      approve: rows
        .filter(
          (row) =>
            row.position === "accept" &&
            positionEffect(row, "accept", rule) === "approve" &&
            positionBlocker(row, rule) === null &&
            !row.keepsSources,
        )
        .map((row) => row.id),
      reopen: [],
    };
  }
  return {
    approve: [],
    reopen: rows
      .filter(
        (row) =>
          row.status === "approved" &&
          row.approvalMethod === "proponent" &&
          amendmentRule(row.kind, rule) === "vote",
      )
      .map((row) => row.id),
  };
}

/**
 * Why the Mesa cannot reopen a decided transactional, or null when it can
 * (POST .../outcome, "reopen"):
 * - `rejected_by_author`: a main author of what it groups rejected it,
 *   which closed it for good; the originals carried on, and a new
 *   transactional is the way to try again;
 * - `sources_closed`: it never replaced what it groups (not validated, or
 *   not accepted by every main author) and one of those amendments is no
 *   longer open (decided, or replaced by another transactional), so it
 *   could never go through.
 * A transactional that did replace its sources keeps them `transacted` and
 * can be reopened. Null for other kinds.
 */
export function transactionalReopenBlocker(row: {
  kind: AmendmentKind;
  validatedAt: Date | null;
  authorsApproval: AcceptanceDecision | null;
  sources: Parameters<typeof unopenSourceReason>[0][];
}): "rejected_by_author" | "sources_closed" | null {
  if (row.kind !== "transactional") return null;
  if (row.authorsApproval === "rejected") return "rejected_by_author";
  const replaced =
    row.validatedAt !== null && row.authorsApproval === "accepted";
  if (replaced) return null;
  return row.sources.some((source) => unopenSourceReason(source) !== null)
    ? "sources_closed"
    : null;
}

/** Messages for transactionalReopenBlocker. */
export const TRANSACTIONAL_REOPEN_MESSAGES: Record<
  NonNullable<ReturnType<typeof transactionalReopenBlocker>>,
  string
> = {
  rejected_by_author:
    "Un autor principal de las enmiendas que agrupa rechazó esta transaccional: para retomarla, propón una nueva",
  sources_closed:
    "Alguna de las enmiendas que agrupa ya está decidida o la sustituye otra transaccional: esta ya no se puede reabrir",
};

/**
 * How many amendments the main presenter of a published document still has
 * to answer (its review mode, MeWorkProponentDto.positionsPending), over the
 * amendments it can see: presented, undecided, without an answer yet, and
 * answerable now (positionBlocker), which needs them published unless an
 * office of the CEA presents the document: a validated one the Secretaría
 * keeps private waits until it publishes it, under either rule.
 */
export function countPositionsPending(
  rows: {
    status: AmendmentStatus;
    admission: AdmissionStatus;
    validatedAt: Date | null;
    publishedAt: Date | null;
    approvalMethod: ApprovalMethod | null;
    authorsApproval: AcceptanceDecision | null;
    presenterSeesValidated?: boolean;
    /** The main presenter's answer, null when there is no position row. */
    position: ProponentPosition | null;
  }[],
  rule: AcceptedAmendmentRule,
): number {
  return rows.filter(
    (row) =>
      row.status === "submitted" &&
      (row.position === null || row.position === "pending") &&
      positionBlocker(row, rule) === null,
  ).length;
}

/**
 * Whether presenting a draft makes it late. An amendment the Secretaría sent
 * back for correction keeps the timing of its first presentation, so fixing
 * it after the window closed does not turn it into a late one.
 */
export function submissionLate(
  previous: { late: boolean; correctionRequestedAt: Date | null },
  lateNow: boolean,
): boolean {
  return previous.correctionRequestedAt ? previous.late : lateNow;
}

/**
 * Whether moving a document's amendment deadline (its own, or the
 * assembly's `amendments_close` it falls back to) from `before` to `after`
 * extends it: later, or removed. Only an extension puts late amendments
 * back on time (user's decision of 2026-12-11, ENM-10); shortening it
 * changes nothing, and with no deadline before nothing was late.
 */
export function deadlineExtended(
  before: Date | null,
  after: Date | null,
): boolean {
  if (before === null) return false;
  return after === null || after.getTime() > before.getTime();
}

/**
 * Whether an extended deadline (deadlineExtended) puts this late amendment
 * back on time: its first presentation (`firstPresentedAt`, the earliest
 * amendment_submitted, which fixed `late`: submissionLate) comes before the
 * new deadline `closesAt` (isPastDeadline, its minute counts), and nobody
 * decided on it yet: presented, undecided and with its admission pending
 * (validated or not), or a draft the Secretaría sent back for a correction.
 * One already admitted or declared not admitted, or decided otherwise
 * (withdrawn, lapsed…), keeps `late` as it was.
 */
export function lateClearedByExtension(
  row: {
    late: boolean;
    status: AmendmentStatus;
    admission: AdmissionStatus;
    decidedAt: Date | null;
  },
  firstPresentedAt: Date | null,
  closesAt: Date | null,
): boolean {
  if (!row.late || firstPresentedAt === null) return false;
  const undecided =
    (row.status === "submitted" &&
      row.admission === "pending" &&
      row.decidedAt === null) ||
    row.status === "draft";
  if (!undecided) return false;
  return closesAt === null || !isPastDeadline(closesAt, firstPresentedAt);
}

/**
 * Numbering an amendment keeps when it is presented again after a
 * correction: its number per document always, and its per-member sequence
 * (and code) while the presenting member is the same. Null means a new one
 * is assigned, as on a first presentation. `codePrefix` is what the code of
 * the presenting member starts with (amendmentCodePrefix): its acronym, or
 * "CEA" for every executive area, which share one sequence.
 */
export function numberingToKeep(
  previous: {
    number: number | null;
    memberSeq: number | null;
    code: string | null;
  },
  codePrefix: string,
): { number: number | null; memberSeq: number | null } {
  // Codes from before carry a space ("CEUM 2"): still the same sequence.
  const sameMember =
    previous.memberSeq !== null &&
    amendmentCodeSeq(previous.code, codePrefix) === previous.memberSeq;
  return {
    number: previous.number,
    memberSeq: sameMember ? previous.memberSeq : null,
  };
}

/** Counts per assembly for the Secretaría's summary on the home page. */
export interface ReviewCounts {
  documentsToValidate: number;
  amendmentsToValidate: number;
  amendmentsToPublish: number;
  documentsOverdue: number;
}

/**
 * An expected document past its internal deadline that was not presented,
 * as the home count reads it (documentsOverdue, its SQL twin in review.ts):
 * the deadline's own minute is on time (isPastDeadline), and one sent back
 * for a correction is not overdue, since the tracking counts it under
 * «Corrección» (trackingBucket, MAN-6).
 */
export function isDocumentOverdue(
  document: {
    status: DocumentStatus;
    dueAt: Date | null;
    correctionNote?: string | null;
    correctionRequestedAt?: Date | null;
  },
  now = new Date(),
): boolean {
  return (
    document.status === "draft" &&
    document.dueAt !== null &&
    !document.correctionNote &&
    !document.correctionRequestedAt &&
    isPastDeadline(document.dueAt, now)
  );
}

export function hasPendingReview(counts: ReviewCounts): boolean {
  return (
    counts.documentsToValidate +
      counts.amendmentsToValidate +
      counts.amendmentsToPublish +
      counts.documentsOverdue >
    0
  );
}

/**
 * Position of every agenda item in reading order: roots by `order`, each
 * followed by its sub-items, depth first. Items in a cycle or with a missing
 * parent come last, in `order`.
 */
export function agendaPositions(
  items: { id: string; parentId: string | null; order: number }[],
): Map<string, number> {
  const children = new Map<string | null, typeof items>();
  const ids = new Set(items.map((item) => item.id));
  for (const item of items) {
    const parent =
      item.parentId !== null && ids.has(item.parentId) ? item.parentId : null;
    const list = children.get(parent) ?? [];
    list.push(item);
    children.set(parent, list);
  }
  for (const list of children.values()) list.sort((a, b) => a.order - b.order);
  const position = new Map<string, number>();
  const visit = (parent: string | null) => {
    for (const item of children.get(parent) ?? []) {
      if (position.has(item.id)) continue;
      position.set(item.id, position.size);
      visit(item.id);
    }
  };
  visit(null);
  for (const item of [...items].sort((a, b) => a.order - b.order)) {
    if (!position.has(item.id)) position.set(item.id, position.size);
  }
  return position;
}
