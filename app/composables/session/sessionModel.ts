/**
 * Pure helpers of the Mesa session console and the projection screen. No Vue
 * or Nuxt here: everything takes DTOs and returns plain data, so the console
 * composable and the components stay thin.
 */
import type {
  AdmissionBody,
  AgendaItemDto,
  AmendmentDto,
  ApprovalWarnings,
  DocumentSummaryDto,
  MemberRef,
  RelationDto,
  SpeakingTurnDto,
  VoteDto,
  VoteInput,
} from "~~/shared/types/api";
import type {
  AmendmentInput,
  AmendmentOp,
  Block,
} from "~~/shared/types/content";
import type {
  AcceptedAmendmentRule,
  AmendmentStatus,
  AssemblySettings,
  AssemblyStatus,
  DocumentStatus,
  LateDocumentDecision,
  Majority,
  VoteMethod,
} from "~~/shared/constants/domain";
import { isUnpublishedDocumentStatus } from "~~/shared/constants/domain";
import { isPublicDocumentStatus } from "~~/shared/utils/agendaSubmissions";
import {
  AMENDMENT_REOPENABLE_STATUSES,
  admissionEligible,
} from "~~/shared/utils/amendmentStateRules";
import {
  amendmentMainAuthor,
  compareAmendments,
} from "~/composables/amendment/workspace";
import {
  answerableAfterDecision,
  rejectedByAnswer,
} from "~~/shared/utils/positions";
import {
  amendmentAnswerRank,
  type AmendmentOrderOptions,
} from "~~/shared/utils/amendmentOrder";
import {
  agendaChildGroups,
  numberAgendaItems,
} from "~~/shared/utils/agendaNumbering";
import { inApprovalOrder } from "~~/shared/utils/approvalOrder";
import {
  finalVoteAction,
  type FinalVoteBlockCause,
} from "~~/shared/utils/finalVoteGate";
import {
  amendmentsMeet,
  approvalImpact,
  consolidateApproved,
  passageFragment,
  type ApprovalImpact,
  type ApprovedConsolidation,
  type Passage,
  type PassageWordingInput,
} from "~~/shared/utils/content/passages";
import { itemTakesOwnVote, latestItemVote } from "~~/shared/utils/controlSheet";
import {
  ELECTION_CANDIDATE_MAX_LENGTH,
  ELECTION_ENTRY_TITLE_PREFIX,
  ELECTION_MAX_CANDIDATES,
  isElectionEntry,
  isVenueElectionPoint,
} from "~~/shared/utils/election";
import {
  sameBlockContent,
  sameIdSet,
  transactionalSeed,
  type TransactionalSeed,
} from "~~/shared/utils/content/transactionalSeed";
import { findOverlaps } from "~~/shared/utils/content/overlaps";
import { rollCallVoters } from "~~/shared/utils/rollCall";
import { withHeadcountPresent } from "~~/shared/utils/headcount";
import {
  ballotKeysOf,
  computeVoteOutcome,
  type VoteOutcome,
} from "~~/shared/utils/votes";
import { errorPayload } from "../api/useApi";
import {
  FINAL_VOTE_AMENDMENTS_OPEN_REASON,
  VOTE_TIE_REASON,
} from "~~/shared/constants/errorReasons";

// Errors ---------------------------------------------------------------------

/**
 * The `data` an API error carried (errorPayload): `{ conflicts }`,
 * `{ undecided }` or `{ tie }`. Null when it carried none.
 */
export function sessionErrorData(
  error: unknown,
): Record<string, unknown> | null {
  const { data } = errorPayload(error);
  return Object.keys(data).length > 0 ? data : null;
}

/**
 * Whether a vote was refused because it ended in a tie the request did not
 * settle (409 VOTE_TIE_REASON, nothing stored): every vote form reads it
 * here, never the flag by hand (ERR-4).
 */
export function isVoteTie(error: unknown): boolean {
  return errorPayload(error).reason === VOTE_TIE_REASON;
}

/**
 * The amendments a refused final vote named as holding it back (409
 * FINAL_VOTE_AMENDMENTS_OPEN_REASON, `blocking`), with why; empty for any
 * other answer.
 */
export function sessionFinalVoteBlocking(
  error: unknown,
): { id: string; cause: FinalVoteBlockCause }[] {
  const payload = errorPayload(error);
  const blocking = payload.data.blocking;
  if (
    payload.reason !== FINAL_VOTE_AMENDMENTS_OPEN_REASON ||
    !Array.isArray(blocking)
  ) {
    return [];
  }
  return blocking.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object") return [];
    const { id, cause } = entry as Record<string, unknown>;
    if (typeof id !== "string") return [];
    return [
      {
        id,
        cause: cause === "unpublished" ? "unpublished" : "undecided",
      },
    ];
  });
}

/** The ids of sessionFinalVoteBlocking, in its order. */
export function sessionFinalVoteBlockingIds(error: unknown): string[] {
  return sessionFinalVoteBlocking(error).map((entry) => entry.id);
}

// Amendment state ------------------------------------------------------------

/**
 * Statuses an amendment can be reopened from: the outcome endpoint's own
 * list (shared/utils/amendmentStateRules.ts).
 */
export const SESSION_REOPENABLE = AMENDMENT_REOPENABLE_STATUSES;

/**
 * Whether the outcome endpoint would reopen it: a status it reopens from
 * and, for a transactional, not turned down by a main author and either
 * one that replaced its sources (they stay replaced) or one whose loaded
 * sources are all still open. One that another transactional got ahead of
 * (it lapsed when the other replaced them) would come back stuck. One its
 * main presenter's acceptance incorporated is taken out by changing that
 * answer while the viewer may record it (`can.position`): reopened, it
 * would only be incorporated again.
 */
export function isSessionReopenable(
  amendment: AmendmentDto,
  byId: ReadonlyMap<string, AmendmentDto>,
): boolean {
  if (!SESSION_REOPENABLE.includes(amendment.status)) return false;
  if (isSessionIncorporated(amendment) && amendment.can.position) return false;
  if (amendment.kind !== "transactional") return true;
  if (sessionTransactionalRejectors(amendment).length > 0) return false;
  if (isSessionReplacing(amendment)) return true;
  return amendment.sourceIds.every((id) => {
    const source = byId.get(id);
    return source === undefined || source.status === "submitted";
  });
}

// Validation by the Secretaría ------------------------------------------------

/**
 * A transactional proposed by a member, waiting for the main author of each
 * amendment it would replace to accept it before the Secretaría checks it.
 * Draft or presented, it is not the Mesa's yet.
 */
export function isSessionAwaitingAuthors(amendment: AmendmentDto): boolean {
  return (
    amendment.reviewState === "pending_authors" &&
    (amendment.status === "submitted" || amendment.status === "draft")
  );
}

/**
 * The parties that turned a transactional down. Any main author saying no
 * closes it and the amendments it would have replaced carry on, whatever
 * status the server records for it. Empty for anything else.
 */
export function sessionTransactionalRejectors(
  amendment: AmendmentDto,
): MemberRef[] {
  if (amendment.kind !== "transactional") return [];
  return amendment.acceptances
    .filter((party) => party.decision === "rejected")
    .map((party) => party.member);
}

/**
 * Approved because the document's main presenter accepted it, without a
 * vote: the document incorporates accepted amendments (regulations by
 * default). If the presenter changes its answer before the final vote, it
 * goes back to undecided.
 */
export function isSessionIncorporated(amendment: AmendmentDto): boolean {
  return (
    amendment.status === "approved" && amendment.approvalMethod === "proponent"
  );
}

/**
 * A transactional that replaced the amendments it groups at some point:
 * validated by the Secretaría (the Mesa's are at once) and accepted by every
 * main author, the moment the server turns its sources `transacted`, or
 * approved (one presented under the earlier rule replaced them then). From
 * then on the answers of its main authors are final, and its sources stay
 * replaced whatever happens to it later (voted down, withdrawn, lapsed or
 * replaced in turn).
 */
export function isSessionReplacing(amendment: AmendmentDto): boolean {
  if (amendment.kind !== "transactional" || amendment.status === "draft") {
    return false;
  }
  if (amendment.status === "approved") return true;
  return (
    amendment.validatedAt !== null &&
    amendment.acceptances.every((party) => party.decision === "accepted")
  );
}

/**
 * The amendments whose settling closed a transactional on its own: one still
 * waiting (it never replaced what it groups, and no main author turned it
 * down) is withdrawn by the server in the same moment one of the amendments
 * it groups is decided, withdrawn, lapsed, declared inadmissible or
 * incorporated (one left behind because another transactional replaced them
 * first lapses instead). That moment tells it apart from one withdrawn by
 * whoever proposed it or by the Mesa: it was closed at the very instant a
 * loaded source stopped being open. Empty for anything else. The DTO does
 * not say why it was withdrawn, so should that amendment be reopened and
 * settled again later, the instants no longer match and it reads as an
 * ordinary withdrawal.
 */
export function sessionClosingSourceIds(
  amendment: AmendmentDto,
  byId: ReadonlyMap<string, AmendmentDto>,
): string[] {
  if (
    amendment.kind !== "transactional" ||
    amendment.status !== "withdrawn" ||
    sessionTransactionalRejectors(amendment).length > 0 ||
    isSessionReplacing(amendment)
  ) {
    return [];
  }
  const closedAt = instant(amendment.decidedAt);
  if (closedAt === null) return [];
  return amendment.sourceIds.filter((id) => {
    const source = byId.get(id);
    return (
      source !== undefined &&
      source.status !== "submitted" &&
      source.status !== "draft" &&
      instant(source.decidedAt) === closedAt
    );
  });
}

/**
 * Whether a transactional closed on its own (sessionClosingSourceIds) comes
 * back by reopening the amendments that closed it, as the server does
 * (transactionalsToRestore): before the final vote (`voted`), and only
 * while every other amendment it groups is still open. When another one
 * was decided since, reopening those alone does not bring it back, and the
 * card says only why it closed.
 */
export function isSessionClosureReversible(
  amendment: AmendmentDto,
  byId: ReadonlyMap<string, AmendmentDto>,
  voted: boolean,
): boolean {
  if (voted) return false;
  const closing = new Set(sessionClosingSourceIds(amendment, byId));
  if (closing.size === 0) return false;
  return amendment.sourceIds.every((id) => {
    if (closing.has(id)) return true;
    const source = byId.get(id);
    return source !== undefined && isSessionOpen(source);
  });
}

/**
 * The transactionals that got ahead of a lapsed one: it still waited (no
 * main author turned it down) when another transactional replaced some
 * amendment it groups, and the server let it lapse in that same moment
 * (the replaced amendment turned `transacted` at the very instant it
 * lapsed). Named through sessionReplacingIds of those amendments, without
 * itself. Empty for anything else, including one the Mesa declared lapsed.
 */
export function sessionLapsingTransactionalIds(
  amendment: AmendmentDto,
  byId: ReadonlyMap<string, AmendmentDto>,
): string[] {
  if (
    amendment.kind !== "transactional" ||
    amendment.status !== "lapsed" ||
    sessionTransactionalRejectors(amendment).length > 0 ||
    isSessionReplacing(amendment)
  ) {
    return [];
  }
  const lapsedAt = instant(amendment.decidedAt);
  if (lapsedAt === null) return [];
  const ids = new Set<string>();
  for (const id of amendment.sourceIds) {
    const source = byId.get(id);
    if (
      source === undefined ||
      source.status !== "transacted" ||
      instant(source.decidedAt) !== lapsedAt
    ) {
      continue;
    }
    for (const replacing of sessionReplacingIds(source, byId)) {
      if (replacing !== amendment.id) ids.add(replacing);
    }
  }
  return [...ids];
}

/** Milliseconds of an ISO date, or null when there is none. */
function instant(value: string | null): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The sources a presented transactional can no longer replace: loaded ones
 * that are not open any more because another transactional replaced them
 * first or they were decided. Empty for anything else, and for one that
 * already replaced its sources or that a main author turned down.
 */
export function sessionSupersededSourceIds(
  amendment: AmendmentDto,
  byId: ReadonlyMap<string, AmendmentDto>,
): string[] {
  if (
    amendment.kind !== "transactional" ||
    amendment.status !== "submitted" ||
    isSessionReplacing(amendment) ||
    sessionTransactionalRejectors(amendment).length > 0
  ) {
    return [];
  }
  return amendment.sourceIds.filter((id) => {
    const source = byId.get(id);
    return source !== undefined && source.status !== "submitted";
  });
}

/**
 * A presented transactional that can never go ahead: some amendment it
 * would replace is no longer open (sessionSupersededSourceIds). The server
 * refuses to validate it or to record the answer that would complete it,
 * so only withdrawing it settles it.
 */
export function isSessionSuperseded(
  amendment: AmendmentDto,
  byId: ReadonlyMap<string, AmendmentDto>,
): boolean {
  return sessionSupersededSourceIds(amendment, byId).length > 0;
}

/**
 * The transactionals that replaced an amendment (it is `transacted`), or
 * that are proposed over it. For a replaced amendment, the loaded one that
 * did it (isSessionReplacing) wins over others built on it; without one,
 * any that no main author turned down. Otherwise, those still open
 * (presented or in draft) that no main author turned down. Unknown ids (not
 * loaded) are kept: they may be the one.
 */
export function sessionReplacingIds(
  amendment: AmendmentDto,
  byId: ReadonlyMap<string, AmendmentDto>,
): string[] {
  const notTurnedDown = (id: string) => {
    const transactional = byId.get(id);
    return (
      !transactional ||
      sessionTransactionalRejectors(transactional).length === 0
    );
  };
  if (amendment.status === "transacted") {
    const replacing = amendment.transactionalIds.filter((id) => {
      const transactional = byId.get(id);
      return transactional !== undefined && isSessionReplacing(transactional);
    });
    return replacing.length > 0
      ? replacing
      : amendment.transactionalIds.filter(notTurnedDown);
  }
  return amendment.transactionalIds.filter((id) => {
    const transactional = byId.get(id);
    if (!transactional) return true;
    return (
      notTurnedDown(id) &&
      (transactional.status === "submitted" || transactional.status === "draft")
    );
  });
}

/**
 * The amendments a transactional replaced: its sources once it did
 * (isSessionReplacing, also after it was decided) and they are
 * `transacted`. Empty while it still waits for its main authors or the
 * Secretaría, and for one that another transactional got ahead of.
 */
export function sessionReplacedIds(
  amendment: AmendmentDto,
  byId: ReadonlyMap<string, AmendmentDto>,
): string[] {
  if (!isSessionReplacing(amendment)) return [];
  return amendment.sourceIds.filter(
    (id) => byId.get(id)?.status === "transacted",
  );
}

/**
 * The transactionals over an amendment that settling it would close: of
 * those proposed over it (sessionReplacingIds), the loaded ones still
 * presented (`submitted`) that have not replaced it yet. Whatever settles
 * the amendment (assent, a vote, withdrawal, lapse, inadmission or the main
 * presenter's acceptance where accepted amendments are incorporated) makes
 * the server withdraw them in the same transaction (transactionalsToClose in
 * server/utils/domain/transactionalClosure.ts), so the console says so
 * before. Drafts are left out, as the server leaves them. Empty for an
 * amendment that is not presented and undecided.
 */
export function sessionPendingTransactionalIds(
  amendment: AmendmentDto,
  byId: ReadonlyMap<string, AmendmentDto>,
): string[] {
  if (amendment.status !== "submitted") return [];
  return sessionReplacingIds(amendment, byId).filter((id) => {
    const transactional = byId.get(id);
    return (
      transactional !== undefined &&
      transactional.kind === "transactional" &&
      transactional.status === "submitted" &&
      !isSessionReplacing(transactional)
    );
  });
}

/**
 * Who a presented transactional still waits for before it replaces what it
 * groups: the main authors that have not accepted it yet or, once every one
 * has, the Secretaría's validation. Neither when nothing is missing.
 */
export function sessionTransactionalWaitsFor(amendment: AmendmentDto): {
  members: MemberRef[];
  validation: boolean;
} {
  const members = amendment.acceptances
    .filter((party) => party.decision !== "accepted")
    .map((party) => party.member);
  return {
    members,
    validation: members.length === 0 && amendment.validatedAt === null,
  };
}

/**
 * Not checked by the Secretaría yet: a transactional still waiting for the
 * main authors of what it replaces, presented and waiting for validation,
 * or sent back to its authors for a correction (a draft again). The Mesa
 * cannot debate, admit or decide it until the Secretaría validates it.
 */
export function isSessionAwaitingValidation(amendment: AmendmentDto): boolean {
  return (
    isSessionAwaitingAuthors(amendment) ||
    (amendment.status === "submitted" &&
      amendment.reviewState === "pending_validation") ||
    (amendment.status === "draft" &&
      amendment.reviewState === "correction_requested")
  );
}

/**
 * Validated but not published: only its authors, the Secretaría and the
 * Mesa see it. It can be debated; the rest of the assembly cannot read it yet.
 */
export function isSessionUnpublished(amendment: AmendmentDto): boolean {
  return amendment.reviewState === "validated";
}

/** The actor may validate it now (presented, not validated yet). */
export function isSessionValidatable(amendment: AmendmentDto): boolean {
  return (
    amendment.status === "submitted" &&
    amendment.reviewState === "pending_validation" &&
    amendment.can.validate
  );
}

/** The actor may make it visible to everyone (validated, not published). */
export function isSessionPublishable(amendment: AmendmentDto): boolean {
  return isSessionUnpublished(amendment) && amendment.can.publish;
}

/**
 * Ids the actor can validate among `ids` (all of the list when omitted), in
 * text order: what a bulk "validate" sends.
 */
export function sessionValidationIds(
  list: AmendmentDto[],
  ids?: string[],
): string[] {
  const wanted = ids ? new Set(ids) : null;
  return sortSessionAmendments(list)
    .filter(
      (amendment) =>
        (!wanted || wanted.has(amendment.id)) &&
        isSessionValidatable(amendment),
    )
    .map((amendment) => amendment.id);
}

/** Submitted and admitted: the Mesa can decide it now. */
export function isSessionOpen(amendment: AmendmentDto): boolean {
  return (
    amendment.status === "submitted" &&
    amendment.admission === "admitted" &&
    !isSessionAwaitingValidation(amendment)
  );
}

/**
 * The options on screen as alternatives, while any of their amendments is
 * still open (isSessionOpen; one not loaded yet counts as open). A vote
 * between them recorded from a console without the projection's control
 * leaves them on screen (user's decision of 2026-11-19): once all are
 * decided they no longer block assent nor seed the next vote. Left
 * undecided ("no_effect"), they still do.
 */
export function openRoomAlternatives(
  options: string[][] | null | undefined,
  byId: ReadonlyMap<string, AmendmentDto>,
): string[][] | null {
  if (!options || options.length === 0) return null;
  const open = options.some((ids) =>
    ids.some((id) => {
      const amendment = byId.get(id);
      return amendment === undefined || isSessionOpen(amendment);
    }),
  );
  return open ? options : null;
}

/**
 * Validated, but late (or manually reviewed) and still waiting for the
 * Mesa's admission decision. Amendments the Secretaría has not validated
 * yet are never here, even though their admission is pending too.
 */
export function isSessionPendingAdmission(amendment: AmendmentDto): boolean {
  return (
    amendment.status === "submitted" &&
    amendment.admission === "pending" &&
    !isSessionAwaitingValidation(amendment)
  );
}

/** Still to be decided by the Mesa: submitted and validated. */
export function isSessionUndecided(amendment: AmendmentDto): boolean {
  return (
    amendment.status === "submitted" && !isSessionAwaitingValidation(amendment)
  );
}

export type SessionAdmissionDecision = AdmissionBody["decision"];

/**
 * Whether the server accepts `decision` for the amendment (the admission
 * endpoint's own admissionEligible, shared/utils/amendmentStateRules.ts):
 * any undecided amendment can be declared inadmissible, on time or late;
 * admitting covers late ones still pending and re-admits those declared
 * inadmissible. Nothing the Secretaría has not validated yet is offered: it
 * checks every amendment before the Mesa decides on it.
 */
export function isSessionAdmissionEligible(
  amendment: AmendmentDto,
  decision: SessionAdmissionDecision,
): boolean {
  if (isSessionAwaitingValidation(amendment)) return false;
  return admissionEligible(amendment, decision);
}

/**
 * Amendments the admission dialog lists for `decision`, in text order: those
 * pending admission plus the ones it was opened for (an on-time amendment to
 * declare inadmissible, an inadmissible one to re-admit), keeping only those
 * the server would accept. Old inadmissions and on-time amendments are never
 * swept in by a bulk action.
 */
export function sessionAdmissionCandidates(
  list: AmendmentDto[],
  decision: SessionAdmissionDecision,
  requested: string[] = [],
): AmendmentDto[] {
  const asked = new Set(requested);
  return sortSessionAmendments(
    list.filter(
      (amendment) =>
        (isSessionPendingAdmission(amendment) || asked.has(amendment.id)) &&
        isSessionAdmissionEligible(amendment, decision),
    ),
  );
}

/** A transactional that still lacks the acceptance of some party. */
export function sessionMissingAcceptances(amendment: AmendmentDto): number {
  if (amendment.kind !== "transactional") return 0;
  return amendment.acceptances.filter((party) => party.decision !== "accepted")
    .length;
}

/**
 * The late amendments a transactional groups that still await the
 * assembly's admission (user's decision of 2026-11-19): the transactional is
 * not decided until the Mesa decides on them, since not admitting one may
 * make it lapse. Empty for any other amendment, or without the list.
 */
export function sessionSourcesAwaitingAdmission(
  amendment: AmendmentDto,
  byId?: ReadonlyMap<string, AmendmentDto>,
): AmendmentDto[] {
  if (amendment.kind !== "transactional" || !byId) return [];
  return amendment.sourceIds
    .map((id) => byId.get(id))
    .filter(
      (source): source is AmendmentDto =>
        !!source && isSessionPendingAdmission(source),
    );
}

/** What an admission decision does to one transactional over an amendment. */
export interface SessionAdmissionEffect {
  transactionalId: string;
  /**
   * `included`: admitted, the transactional replaces it (now, or once it is
   * in force); `leaves`: not admitted, it leaves the transactional, which
   * goes on with its other parents; `lapses`: not admitted, the
   * transactional is left with no parent and lapses.
   */
  effect: "included" | "leaves" | "lapses";
}

/**
 * What deciding the admission of `amendmentId` (with the others decided at
 * once, `decidedIds`) does to the open transactionals over it, as the server
 * does it (decideAmendmentAdmission; user's decision of 2026-11-19).
 */
export function sessionAdmissionTransactionalEffects(
  amendmentId: string,
  decision: "admitted" | "inadmissible",
  decidedIds: readonly string[],
  byId: ReadonlyMap<string, AmendmentDto>,
): SessionAdmissionEffect[] {
  const decided = new Set([amendmentId, ...decidedIds]);
  const effects: SessionAdmissionEffect[] = [];
  for (const transactional of byId.values()) {
    if (
      transactional.kind !== "transactional" ||
      transactional.status !== "submitted" ||
      !transactional.sourceIds.includes(amendmentId)
    ) {
      continue;
    }
    if (decision === "admitted") {
      effects.push({ transactionalId: transactional.id, effect: "included" });
      continue;
    }
    const left = transactional.sourceIds.filter((id) => !decided.has(id));
    effects.push({
      transactionalId: transactional.id,
      effect: left.length > 0 ? "leaves" : "lapses",
    });
  }
  return effects;
}

/**
 * Whether the Mesa may approve or vote it right now: open, accepted by
 * every party of a transactional, with no grouped amendment still awaiting
 * its admission (with `byId`), and public (nothing is decided that
 * delegates cannot read; the server answers 409 otherwise).
 */
export function isSessionDecidable(
  amendment: AmendmentDto,
  byId?: ReadonlyMap<string, AmendmentDto>,
): boolean {
  return (
    isSessionOpen(amendment) &&
    amendment.publishedAt !== null &&
    sessionMissingAcceptances(amendment) === 0 &&
    sessionSourcesAwaitingAdmission(amendment, byId).length === 0
  );
}

/**
 * Whether it can be a source of a transactional now: open, or late and
 * awaiting the assembly (linked, replaced only once admitted; user's
 * decision of 2026-11-19), public (the server refuses private sources:
 * delegates could not read what is merged) and, for a transactional,
 * accepted by every main author (until then its originals are still there,
 * and the server refuses it as a source).
 */
export function isSessionTransactable(amendment: AmendmentDto): boolean {
  return (
    (isSessionOpen(amendment) || isSessionPendingAdmission(amendment)) &&
    amendment.publishedAt !== null &&
    sessionMissingAcceptances(amendment) === 0
  );
}

/**
 * Whether this actor can put it on the projection: only public amendments
 * are projected, so a private one needs someone who can publish it first.
 */
export function isSessionProjectable(amendment: AmendmentDto): boolean {
  return amendment.publishedAt !== null || isSessionPublishable(amendment);
}

/**
 * Whether this actor can put it under debate: the Mesa can decide it now
 * and the projection can show it (see isSessionProjectable).
 */
export function isSessionDebatable(amendment: AmendmentDto): boolean {
  return isSessionOpen(amendment) && isSessionProjectable(amendment);
}

// The main presenter's answer -------------------------------------------------

/**
 * What the console offers to record the answer of the document's main
 * presenter, which the Mesa gives for it in the room. Only published
 * amendments are answered (validated and, if late, admitted: what
 * `can.position` says), never after the final vote, and an incorporated one
 * keeps its answer open until then (changing it takes it out of the text).
 * One the assembly approved otherwise (by a vote, by assent or as a formal
 * one) keeps its answer open too, and changing it changes nothing else
 * (answerableAfterDecision, user's decision of 2026-11-19).
 * - null: nothing to offer, now or later from here;
 * - `waitsPublication`: open to the Mesa but still private, so no answer can
 *   be recorded until the Secretaría publishes it: the console shows the
 *   answer disabled, with that reason.
 * Whatever is offered can be accepted: a private amendment is only answered
 * by who `can.position` lets see it, so the document's rule never blocks
 * the acceptance here (the old `acceptBlocked` was always false where it
 * was read). The rule is kept in the signature for the callers.
 */
export interface SessionPositionMenu {
  waitsPublication: boolean;
}

export function sessionPositionMenu(
  amendment: AmendmentDto,
  _rule: AcceptedAmendmentRule,
  voted: boolean,
): SessionPositionMenu | null {
  if (voted) return null;
  if (
    amendment.status !== "submitted" &&
    !isSessionIncorporated(amendment) &&
    !answerableAfterDecision(amendment) &&
    !rejectedByAnswer(amendment, amendment.outcomeVote !== null)
  ) {
    return null;
  }
  // The server lets the main presenter answer what it sees: a validated,
  // private amendment when an office of the CEA presents the document
  // (`can.position`), which may then be accepted.
  if (amendment.publishedAt === null && !amendment.can.position) {
    // Validated, admitted and accepted by every main author, only private:
    // the Mesa sees why it cannot answer it yet.
    const reached =
      isSessionOpen(amendment) && sessionMissingAcceptances(amendment) === 0;
    return reached && (amendment.can.position || amendment.can.moderate)
      ? { waitsPublication: true }
      : null;
  }
  return amendment.can.position ? { waitsPublication: false } : null;
}

/**
 * The Mesa recorded this answer for the main presenter (said as "La Mesa,
 * en nombre de UPV"). An answer set back to pending is not one: it reads as
 * the main presenter's ("Respuesta de UPV:", pending), whoever cleared it.
 */
export function isSessionPositionByMesa(
  position: AmendmentDto["position"],
): boolean {
  return (
    position !== null &&
    position.recordedBy === "mesa" &&
    position.position !== "pending"
  );
}

/**
 * The debate order of every amendment list (compareAmendments: text order,
 * then presentation order). Once the document's answers are public
 * (`byAnswer`), grouped first by the main presenter's answer: accepted,
 * transactions, rejected, the rest, rejected formal ones last
 * (shared/utils/amendmentOrder.ts).
 */
export function sortSessionAmendments(
  list: AmendmentDto[],
  options: AmendmentOrderOptions = {},
): AmendmentDto[] {
  return [...list].sort((a, b) => compareAmendments(a, b, options));
}

// Queue ----------------------------------------------------------------------

export type SessionQueueEntry =
  | {
      type: "amendment";
      amendment: AmendmentDto;
      /**
       * A global replacement that shares a passage with another amendment
       * of the queue, or an amendment that shares one with a global
       * replacement: not grouped together (MOT-5), and never ticked for a
       * bloc, as a group's rows are not (a bloc vote checks no collision).
       */
      sharesPassage?: true;
    }
  | {
      type: "cluster";
      id: string;
      amendments: AmendmentDto[];
      /**
       * Members the Mesa can still transact: submitted, admitted and public
       * (isSessionTransactable).
       */
      openIds: string[];
    };

export interface SessionQueue {
  /**
   * Amendments the Secretaría has not validated yet (or sent back for a
   * correction), in text order. They are not part of the debate.
   */
  validation: AmendmentDto[];
  /** Late amendments waiting for an admission decision, in text order. */
  pending: AmendmentDto[];
  /**
   * Everything else, in debate order (sortSessionAmendments), with
   * overlapping ones grouped.
   */
  entries: SessionQueueEntry[];
}

/** Amendments that take part in overlap clusters: live or already in the text. */
function clusterable(amendment: AmendmentDto): boolean {
  return (
    amendment.ops.length > 0 &&
    amendment.admission === "admitted" &&
    !isSessionAwaitingValidation(amendment) &&
    (amendment.status === "submitted" || amendment.status === "approved")
  );
}

/**
 * The console queue of a document. Drafts are left out, except those the
 * Secretaría sent back for a correction. Amendments not validated yet go to
 * their own group, outside the debate. Late amendments pending admission
 * come next; the rest follow the debate order (sortSessionAmendments: the
 * text's, grouped by the main presenter's answer once the answers are
 * public), and amendments that act on the same passage (findOverlaps) are
 * grouped where the first of them appears, even when their answers differ:
 * they are debated together. A global replacement is never grouped (MOT-5).
 */
export function buildSessionQueue(
  list: AmendmentDto[],
  options: AmendmentOrderOptions = {},
): SessionQueue {
  const sorted = sortSessionAmendments(
    list.filter(
      (amendment) =>
        amendment.status !== "draft" || isSessionAwaitingValidation(amendment),
    ),
    options,
  );
  const validation = sorted.filter(isSessionAwaitingValidation);
  const ready = sorted.filter(
    (amendment) => !isSessionAwaitingValidation(amendment),
  );
  const pending = ready.filter(isSessionPendingAdmission);
  const rest = ready.filter(
    (amendment) => !isSessionPendingAdmission(amendment),
  );

  const overlapping = rest.filter(clusterable);
  const input = (amendment: AmendmentDto) => ({
    id: amendment.id,
    ops: amendment.ops,
  });
  // A global replacement meets amendments all over the text: grouped, it
  // would chain them into one group and send the debate back and forth
  // across the document (MOT-5). It keeps its own row.
  const report = findOverlaps(
    overlapping.filter((amendment) => !amendment.globalReplace).map(input),
  );
  const globalIds = new Set(
    overlapping
      .filter((amendment) => amendment.globalReplace)
      .map((amendment) => amendment.id),
  );
  const sharing = new Set<string>();
  if (globalIds.size > 0) {
    for (const pair of findOverlaps(overlapping.map(input)).pairs) {
      // Both sides: the partner of a global replacement would otherwise
      // be offered for a bloc vote, which never checks collisions.
      if (globalIds.has(pair.a) || globalIds.has(pair.b)) {
        sharing.add(pair.a);
        sharing.add(pair.b);
      }
    }
  }
  const clusterOf = new Map<string, number>();
  report.clusters.forEach((cluster, index) => {
    cluster.forEach((id) => clusterOf.set(id, index));
  });

  const entries: SessionQueueEntry[] = [];
  const emitted = new Set<number>();
  for (const amendment of rest) {
    const index = clusterOf.get(amendment.id);
    if (index === undefined) {
      entries.push(
        sharing.has(amendment.id)
          ? { type: "amendment", amendment, sharesPassage: true }
          : { type: "amendment", amendment },
      );
      continue;
    }
    if (emitted.has(index)) continue;
    emitted.add(index);
    const members = rest.filter((other) => clusterOf.get(other.id) === index);
    entries.push({
      type: "cluster",
      id: members[0]!.id,
      amendments: members,
      openIds: members.filter(isSessionTransactable).map((other) => other.id),
    });
  }
  return { validation, pending, entries };
}

/**
 * Figures of the debate queue: amendments the Secretaría has not validated
 * yet are counted apart, since the Mesa cannot decide them. `presented`
 * counts every one past draft, validated or not: the figure the agenda
 * shows for the document (its amendmentCount), so both say the same.
 */
export function sessionQueueCounts(list: AmendmentDto[]): {
  presented: number;
  total: number;
  undecided: number;
  approved: number;
  awaitingValidation: number;
  /**
   * Undecided ones the main presenter can answer now and has not (UXS-20),
   * as «Sin responder» in the control sheet: no answer, or set back to
   * pending; a private one that waits to be published does not count.
   */
  unanswered: number;
} {
  const awaiting = list.filter(isSessionAwaitingValidation);
  const listed = list.filter(
    (amendment) =>
      amendment.status !== "draft" && !isSessionAwaitingValidation(amendment),
  );
  return {
    presented: list.filter((amendment) => amendment.status !== "draft").length,
    total: listed.length,
    undecided: listed.filter(isSessionUndecided).length,
    approved: listed.filter((amendment) => amendment.status === "approved")
      .length,
    awaitingValidation: awaiting.length,
    unanswered: listed.filter(
      (amendment) =>
        amendment.status === "submitted" &&
        (amendment.position?.position ?? "pending") === "pending" &&
        // The rule only decides whether «La acepta» is offered.
        sessionPositionMenu(amendment, "vote", false)?.waitsPublication ===
          false,
    ).length,
  };
}

/**
 * Who the amendments outside the debate are waiting for: the Secretaría
 * (presented, not validated yet), their authors (sent back for a
 * correction) or the main authors of the amendments a member's
 * transactional would replace (they have to accept it first).
 */
export function sessionValidationBreakdown(list: AmendmentDto[]): {
  toValidate: number;
  inCorrection: number;
  awaitingAuthors: number;
} {
  const awaiting = list.filter(isSessionAwaitingValidation);
  const inCorrection = awaiting.filter(
    (amendment) => amendment.reviewState === "correction_requested",
  ).length;
  const awaitingAuthors = awaiting.filter(isSessionAwaitingAuthors).length;
  return {
    toValidate: awaiting.length - inCorrection - awaitingAuthors,
    inCorrection,
    awaitingAuthors,
  };
}

/**
 * A transactional that still waits for the answer of some main author:
 * proposed by a member and not passed to the Secretaría yet, or drafted by
 * the Mesa in the room and not accepted by everyone yet. One a main author
 * turned down waits for nobody.
 */
function waitsForAuthors(amendment: AmendmentDto): boolean {
  if (sessionTransactionalRejectors(amendment).length > 0) return false;
  return (
    isSessionAwaitingAuthors(amendment) ||
    (isSessionOpen(amendment) && sessionMissingAcceptances(amendment) > 0)
  );
}

/** What the final vote does with an amendment as the console reads it. */
function sessionFinalVoteAction(amendment: AmendmentDto) {
  return finalVoteAction({
    status: amendment.status,
    validated: amendment.validatedAt !== null,
    published: amendment.publishedAt !== null,
  });
}

/**
 * What still stops the final vote, split by who has to act, in text order,
 * as the server's gate decides it (finalVoteGate, user's decision of
 * 2026-12-09; it holds whatever the result):
 * - `undecided`: published and undecided: the Mesa decides them (or the
 *   main presenter's answer incorporates them);
 * - `superseded`: transactionals that can never go ahead because another
 *   one replaced, or a decision settled, an amendment they would replace
 *   (isSessionSuperseded): the Mesa or whoever proposed them withdraws them;
 * - `late`: presented after the deadline, the assembly has not decided
 *   whether to treat them;
 * - `awaitingAuthors`: transactionals drafted in the room whose main authors
 *   have not all accepted them yet;
 * - `unpublished`: validated and not published, undecided or approved (an
 *   acceptance of the main presenter needs no publication when an office of
 *   the CEA presents the document): the Secretaría publishes them, or the
 *   Mesa decides the undecided ones.
 * `lapsing` stops nothing: presented and never validated (late or not, a
 * member's transactional still waiting for its main authors included), they
 * lapse when the final vote is recorded, which says so beforehand.
 * `serverIds` are the ids a refused final vote reported (409
 * FINAL_VOTE_AMENDMENTS_OPEN_REASON): they count too, unless the console
 * already knows they hold nothing back. Ids the console has not loaded
 * count as undecided.
 */
export function sessionFinalVoteBlockers(
  list: AmendmentDto[],
  serverIds: string[] = [],
): {
  undecided: string[];
  superseded: string[];
  late: string[];
  awaitingAuthors: string[];
  unpublished: string[];
  lapsing: string[];
} {
  const byId = new Map(list.map((amendment) => [amendment.id, amendment]));
  const ordered = sortSessionAmendments(list);
  const ids = ordered
    .filter((amendment) => sessionFinalVoteAction(amendment)?.kind === "block")
    .map((amendment) => amendment.id);
  const lapsing = ordered
    .filter((amendment) => sessionFinalVoteAction(amendment)?.kind === "lapse")
    .map((amendment) => amendment.id);
  const known = new Set(ids);
  for (const id of serverIds) {
    if (known.has(id)) continue;
    const amendment = byId.get(id);
    if (amendment && sessionFinalVoteAction(amendment)?.kind !== "block") {
      continue;
    }
    known.add(id);
    ids.push(id);
  }
  const undecided: string[] = [];
  const superseded: string[] = [];
  const late: string[] = [];
  const awaitingAuthors: string[] = [];
  const unpublished: string[] = [];
  for (const id of ids) {
    const amendment = byId.get(id);
    const action = amendment ? sessionFinalVoteAction(amendment) : null;
    // Unknown, or turned down by a main author yet still presented (the
    // server normally closes it): nobody but the Mesa can settle it.
    if (!amendment || sessionTransactionalRejectors(amendment).length > 0) {
      undecided.push(id);
    } else if (action?.kind === "block" && action.cause === "unpublished") {
      unpublished.push(id);
    } else if (isSessionSuperseded(amendment, byId)) superseded.push(id);
    else if (waitsForAuthors(amendment)) awaitingAuthors.push(id);
    else if (isSessionPendingAdmission(amendment)) late.push(id);
    else undecided.push(id);
  }
  return {
    undecided,
    superseded,
    late,
    awaitingAuthors,
    unpublished,
    lapsing,
  };
}

export type SessionFinalVoteReason =
  | { key: "notVoted" }
  | { key: "notPublished" }
  | { key: "notTreated" }
  | { key: "lateUndecided" }
  | { key: "amendmentsLoading" }
  | { key: "undecided"; count: number }
  | { key: "superseded"; count: number }
  | { key: "late"; count: number }
  | { key: "awaitingAuthors"; count: number }
  | { key: "unpublished"; count: number }
  | { key: "pendingWordings"; count: number };

/**
 * Why the final vote on a document cannot be recorded yet, one reason per
 * party that has to act. Empty when it can. Until the document's amendments
 * arrive, an empty list would read as "nothing undecided", so that is a
 * reason too.
 */
export function sessionFinalVoteReasons(input: {
  document: { voted: boolean; status: DocumentStatus } | null;
  amendmentsLoaded: boolean;
  blockers: ReturnType<typeof sessionFinalVoteBlockers>;
  /** Passages where approved amendments collide that the Mesa has not worded. */
  pendingWordings?: number;
  /**
   * The assembly's decision on the document if it came in late (its
   * summary's `lateDecision`): «No tratarlo» holds the vote back, as the
   * server does (owner's decision of 2026-12-16).
   */
  lateDecision?: LateDocumentDecision | null;
  /**
   * It came in late and the assembly has not decided to treat it yet
   * (awaitsLateDecision on its summary): the vote waits for «Tratarlo», as
   * the server's 409 `document_late_undecided` (owner's decision of
   * 2026-12-16).
   */
  lateUndecided?: boolean;
}): SessionFinalVoteReason[] {
  const { document, blockers } = input;
  if (!document) return [];
  if (!document.voted) return [{ key: "notVoted" }];
  if (document.status !== "published") return [{ key: "notPublished" }];
  if (input.lateDecision === "not_treated") return [{ key: "notTreated" }];
  if (input.lateUndecided) return [{ key: "lateUndecided" }];
  if (!input.amendmentsLoaded) return [{ key: "amendmentsLoading" }];
  const reasons: SessionFinalVoteReason[] = [];
  for (const key of [
    "undecided",
    "superseded",
    "late",
    "awaitingAuthors",
    "unpublished",
  ] as const) {
    const count = blockers[key].length;
    if (count > 0) reasons.push({ key, count });
  }
  if (input.pendingWordings) {
    reasons.push({ key: "pendingWordings", count: input.pendingWordings });
  }
  return reasons;
}

// Debate ---------------------------------------------------------------------

/**
 * Where an amendment stands in the session, as one status the console and
 * the queue show with what happens next:
 * - `turned_down`: a transactional some main author did not accept: it is
 *   closed and the amendments it would have replaced carry on;
 * - `closed`: a transactional the server closed on its own because an
 *   amendment it groups was settled first (sessionClosingSourceIds, only
 *   known with `byId`);
 * - `superseded`: a presented transactional that can never go ahead,
 *   since an amendment it would replace is no longer open
 *   (isSessionSuperseded, only known with `byId`): it has to be withdrawn;
 * - `awaiting_authors`: a member's transactional the main authors of what
 *   it replaces have not accepted yet (before the Secretaría checks it);
 * - `awaiting_validation`: the Secretaría has not checked it;
 * - `correction_requested`: back with its authors for a correction;
 * - `late`: validated but presented after the deadline, waiting for the
 *   assembly's decision to treat it;
 * - `acceptances`: a transactional drafted in the room whose main authors
 *   have not all accepted it yet;
 * - `open`: the Mesa can decide it now;
 * - `incorporated`: approved without a vote because the document's main
 *   presenter accepted it;
 * - otherwise its final status.
 */
export type SessionAmendmentStage =
  | "turned_down"
  | "closed"
  | "superseded"
  | "awaiting_authors"
  | "awaiting_validation"
  | "correction_requested"
  | "late"
  | "sources_admission"
  | "acceptances"
  | "open"
  | "incorporated"
  | Exclude<AmendmentStatus, "submitted">;

export function sessionAmendmentStage(
  amendment: AmendmentDto,
  byId?: ReadonlyMap<string, AmendmentDto>,
): SessionAmendmentStage {
  if (sessionTransactionalRejectors(amendment).length > 0) {
    return "turned_down";
  }
  if (byId && sessionClosingSourceIds(amendment, byId).length > 0) {
    return "closed";
  }
  if (byId && isSessionSuperseded(amendment, byId)) return "superseded";
  if (isSessionAwaitingAuthors(amendment)) return "awaiting_authors";
  if (isSessionAwaitingValidation(amendment)) {
    return amendment.reviewState === "correction_requested"
      ? "correction_requested"
      : "awaiting_validation";
  }
  if (isSessionIncorporated(amendment)) return "incorporated";
  if (amendment.status !== "submitted") return amendment.status;
  if (amendment.admission !== "admitted") return "late";
  if (sessionSourcesAwaitingAdmission(amendment, byId).length > 0) {
    return "sources_admission";
  }
  if (sessionMissingAcceptances(amendment) > 0) return "acceptances";
  return "open";
}

/**
 * The amendment "Siguiente" puts under debate: the first one this actor can
 * debate (validated, admitted, undecided, and public or publishable by them:
 * isSessionDebatable) after `currentId` in the order of the queue, wrapping
 * around to those skipped before it. Late amendments still waiting for the
 * assembly's decision, those not validated yet, private ones the actor
 * cannot publish, decided ones and transactionals that can no longer go
 * ahead (isSessionSuperseded) are never offered. When the current one was
 * transacted, the transactional debated in its place comes first, wherever
 * it sits in the text. Null when nothing else is left.
 */
export function sessionNextAmendmentId(
  queue: SessionQueue,
  currentId: string | null,
  debatable: (amendment: AmendmentDto) => boolean = isSessionDebatable,
): string | null {
  const byId = new Map<string, AmendmentDto>();
  for (const entry of queue.entries) {
    const members =
      entry.type === "amendment" ? [entry.amendment] : entry.amendments;
    members.forEach((amendment) => byId.set(amendment.id, amendment));
  }
  const order = sessionQueueOrder(queue).filter((id) => {
    const amendment = byId.get(id);
    return (
      amendment !== undefined &&
      debatable(amendment) &&
      !isSessionSuperseded(amendment, byId)
    );
  });
  const current = currentId ? byId.get(currentId) : undefined;
  if (current?.status === "transacted") {
    const replacing = sessionReplacingIds(current, byId).find((id) =>
      order.includes(id),
    );
    if (replacing) return replacing;
  }
  const index = currentId ? order.indexOf(currentId) : -1;
  const after = index === -1 ? order : order.slice(index + 1);
  const before = index === -1 ? [] : order.slice(0, index);
  return [...after, ...before].find((id) => id !== currentId) ?? null;
}

export interface SessionAgendaTarget {
  row: SessionAgendaRow;
  /** Its only published document, debated with the item; null otherwise. */
  document: DocumentSummaryDto | null;
  /**
   * Back to an item voted as a whole, its sub-items gone through, to vote
   * it (sessionNextAgendaTarget).
   */
  returning: boolean;
}

/** How the agenda is gone through around the items voted as a whole. */
export interface SessionAgendaFlow {
  /**
   * The item's own vote when it is voted as a whole («Se vota el punto»
   * and it takes a vote of its own): `pending` until one is in force, then
   * `recorded`; null for any other item.
   */
  vote: (row: SessionAgendaRow) => "pending" | "recorded" | null;
  /**
   * The Mesa has gone through the item: it reads treated (the control
   * sheet's rule) or one of its documents has been on screen, which also
   * holds for one presented while it waited for a vote, never marked.
   */
  goneThrough: (row: SessionAgendaRow) => boolean;
}

/** The index after the last row under `index` (rows are depth-first). */
function subtreeEnd(rows: readonly SessionAgendaRow[], index: number): number {
  const depth = rows[index]?.depth ?? 0;
  let end = index + 1;
  while (end < rows.length && rows[end]!.depth > depth) end++;
  return end;
}

/**
 * Whether the Mesa has gone through an item (SessionAgendaFlow.goneThrough):
 * it reads treated, or one of its documents has been on screen. An item
 * presented while it waited for a vote (a sub-item whose candidacy was
 * still voted, one marked «Se vota el punto») is never marked treated, nor
 * is one whose mark the Mesa took away, but its projected text still says
 * the Mesa went through it.
 */
export function sessionItemGoneThrough(
  row: Pick<SessionAgendaRow, "item" | "documents">,
  treatedItemIds: ReadonlySet<string>,
  projectedDocumentIds: ReadonlySet<string>,
): boolean {
  return (
    treatedItemIds.has(row.item.id) ||
    row.documents.some((document) => projectedDocumentIds.has(document.id))
  );
}

/**
 * Whether the Mesa has yet to go through some item under this one
 * (SessionAgendaFlow.goneThrough): an item voted as a whole goes through
 * them before its vote.
 */
export function sessionSubItemsLeft(
  rows: readonly SessionAgendaRow[],
  itemId: string,
  goneThrough: (row: SessionAgendaRow) => boolean,
): boolean {
  const index = rows.findIndex((row) => row.item.id === itemId);
  if (index === -1) return false;
  return rows
    .slice(index + 1, subtreeEnd(rows, index))
    .some((row) => !goneThrough(row));
}

/**
 * The agenda item after `currentId` (the first one when nothing is under
 * debate), with its document when it has exactly one published: the Mesa
 * moves to the item and its text in one step. Null after the last item.
 *
 * An item voted as a whole («Se vota el punto», `flow`; user's decision of
 * 2026-11-21, an election among the candidacies under it) is gone through
 * first, then its sub-items one by one, and after the last of them the
 * Mesa goes back to it to vote it (`returning`), the innermost first when
 * several end there. From the item itself, once its vote is in force or
 * every sub-item is gone through, the next is the item after its
 * sub-items.
 */
export function sessionNextAgendaTarget(
  rows: SessionAgendaRow[],
  currentId: string | null,
  flow?: SessionAgendaFlow,
): SessionAgendaTarget | null {
  const index = currentId
    ? rows.findIndex((row) => row.item.id === currentId)
    : -1;
  let nextIndex = index + 1;
  const current = rows[index];
  if (current && flow) {
    const end = subtreeEnd(rows, index);
    const vote = flow.vote(current);
    if (
      end > index + 1 &&
      vote !== null &&
      (vote === "recorded" ||
        !sessionSubItemsLeft(rows, current.item.id, flow.goneThrough))
    ) {
      nextIndex = end;
    }
    // Leaving an item voted as a whole that waits for its vote: back to it.
    let depth = current.depth;
    for (let at = index - 1; at >= 0 && depth > 0; at--) {
      const ancestor = rows[at]!;
      if (ancestor.depth >= depth) continue;
      depth = ancestor.depth;
      if (subtreeEnd(rows, at) > nextIndex) break;
      if (flow.vote(ancestor) === "pending") return target(ancestor, true);
    }
  }
  const row = rows[nextIndex];
  return row ? target(row, false) : null;
}

function target(
  row: SessionAgendaRow,
  returning: boolean,
): SessionAgendaTarget {
  const published = row.documents.filter(
    (document) => document.status === "published",
  );
  return {
    row,
    document: published.length === 1 ? published[0]! : null,
    returning,
  };
}

/** The published documents of an agenda item, in the agenda's order. */
export function sessionItemDocuments(
  row: Pick<SessionAgendaRow, "documents"> | null | undefined,
): DocumentSummaryDto[] {
  return (row?.documents ?? []).filter(
    (document) => document.status === "published",
  );
}

/**
 * The published document of the same agenda item after `documentId`, which
 * the Mesa moves the debate to before the next item. Null after the last
 * one, or when the document is not one of the item's.
 */
export function sessionNextItemDocument(
  row: Pick<SessionAgendaRow, "documents"> | null | undefined,
  documentId: string | null,
): DocumentSummaryDto | null {
  if (!documentId) return null;
  const documents = sessionItemDocuments(row);
  const index = documents.findIndex((document) => document.id === documentId);
  return index === -1 ? null : (documents[index + 1] ?? null);
}

// Live connection ------------------------------------------------------------

export type SessionConnection = "live" | "polling" | "connecting" | "offline";

/**
 * What the live badge says. Before the first connection is ready the
 * console is still connecting, not offline; once it has been live, losing
 * the stream reads as offline until polling takes over.
 */
export function sessionConnectionState(
  connected: boolean,
  polling: boolean,
  everConnected: boolean,
): SessionConnection {
  if (connected) return "live";
  if (polling) return "polling";
  return everConnected ? "offline" : "connecting";
}

/**
 * The console's badge (SES-10, user's decision of 2026-12-09): the live
 * stream's state, and `stale` while the stream is up but one of the
 * console's reads failed and has not recovered yet, so what it shows may be
 * behind («Conectado · Mostrando los últimos datos recibidos», or «Conectado
 * · No se han podido cargar los datos» when nothing of what failed ever
 * arrived, as Directo says it; the toolbar picks the words). While the
 * stream is down and the console polls, a read that failed means the polls
 * fail too, so «Se actualiza periódicamente» would be false: it reads
 * `staleOffline` («Sin conexión · Mostrando los últimos datos recibidos», or
 * «… · No se han podido cargar los datos» when it never arrived,
 * user's decision of 2026-12-09). Offline and connecting win.
 */
export type ConsoleConnection = SessionConnection | "stale" | "staleOffline";

export function consoleConnectionState(
  connection: SessionConnection,
  readsFailed: boolean,
): ConsoleConnection {
  if (!readsFailed) return connection;
  if (connection === "live") return "stale";
  if (connection === "polling") return "staleOffline";
  return connection;
}

/** Whether the console's badge says what it shows may be behind. */
export function isConsoleStale(state: ConsoleConnection): boolean {
  return state === "stale" || state === "staleOffline";
}

// Speaking turns -------------------------------------------------------------

export interface SessionSpeakers {
  /** Who has the floor now. */
  speaking: SpeakingTurnDto | null;
  /** Waiting turns, in the order they will speak. */
  waiting: SpeakingTurnDto[];
  /** Turns that already spoke, latest first. */
  done: SpeakingTurnDto[];
}

function time(value: string | null): number {
  const parsed = value ? new Date(value).getTime() : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * The speaking turns split as the Mesa reads them. Waiting turns follow
 * their position (then the order they were written down); cancelled ones
 * are left out. Should two turns be speaking at once, the latest to start
 * has the floor.
 */
export function sessionSpeakers(turns: SpeakingTurnDto[]): SessionSpeakers {
  const waiting = turns
    .filter((turn) => turn.status === "waiting")
    .sort(
      (a, b) =>
        a.position - b.position ||
        time(a.createdAt) - time(b.createdAt) ||
        a.id.localeCompare(b.id),
    );
  const speaking =
    turns
      .filter((turn) => turn.status === "speaking")
      .sort((a, b) => time(b.startedAt) - time(a.startedAt))[0] ?? null;
  const done = turns
    .filter((turn) => turn.status === "done")
    .sort(
      (a, b) =>
        time(b.endedAt) - time(a.endedAt) ||
        time(b.startedAt) - time(a.startedAt),
    );
  return { speaking, waiting, done };
}

/**
 * The place a waiting turn moves to, one step up (-1) or down (1): its
 * 0-based index among the waiting turns, which is what the console sends
 * as `position`. Null when it cannot move that way. `pending`, the place
 * a move still under way takes it to, counts as where it is: clicks made
 * while the PUT goes add up to one target (SAL-2).
 */
export function sessionTurnMoveIndex(
  waiting: SpeakingTurnDto[],
  id: string,
  step: 1 | -1,
  pending?: number,
): number | null {
  const at = waiting.findIndex((turn) => turn.id === id);
  if (at === -1) return null;
  const index = pending ?? at;
  const target = index + step;
  return target >= 0 && target < waiting.length ? target : null;
}

/** Whole seconds since `startedAt`, never negative (clocks may disagree). */
export function sessionElapsedSeconds(
  startedAt: string | null,
  now: number,
): number {
  if (!startedAt) return 0;
  const start = new Date(startedAt).getTime();
  if (!Number.isFinite(start)) return 0;
  return Math.max(0, Math.floor((now - start) / 1000));
}

/** "m:ss", or "h:mm:ss" from an hour on. */
export function sessionFormatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}`
    : `${minutes}:${rest}`;
}

/**
 * Whether a live event may change the speaking turns: a turn was written
 * down, given the floor, ended, removed or moved, or who sees them changed
 * (`speakers`); or the client lost track and must refetch everything
 * (`poll`). A change of the live state is not one: the Mesa's list follows
 * the agenda item in debate, and the console refetches it only when that
 * item changes (sessionLiveMoved), not on every move of the debate.
 */
export function isSessionSpeakersEvent(event: {
  type: string;
  entityType: string;
}): boolean {
  return event.type === "poll" || event.entityType === "speakers";
}

/**
 * Whether a live event may change where the agenda items stand in the
 * session (GET .../session-progress, sessionTreatedItems): a mark in the
 * control sheet, a document (its final vote and its annulment come as
 * `document_voted` and `final_vote_annulled`), an agenda item or the
 * assembly (its status: the session opening), and the
 * votes that rule reads: an agenda item's own (a `vote` with no document)
 * and the final vote of the document the console shows. An amendment's
 * vote changes nothing there, nor does the live state unless it moves to
 * another document or item (sessionLiveMoved). A poll refetches everything
 * apart.
 */
export function affectsSessionProgress(
  event: { entityType: string; entityId: string; documentId?: string },
  finalVoteId: string | null | undefined,
): boolean {
  // The assembly: the session opening with a document on screen marks it
  // projected with no move of the live state (markOnScreenAtOpen).
  switch (event.entityType) {
    case "control_sheet":
    case "document":
    case "agenda_item":
    case "assembly":
      return true;
    case "vote":
      return (
        !event.documentId ||
        (Boolean(finalVoteId) && event.entityId === finalVoteId)
      );
    default:
      return false;
  }
}

/** What of the live state the console's speakers and progress follow. */
export interface SessionLivePointer {
  documentId: string | null;
  agendaItemId: string | null;
}

/**
 * How the live state moved between two reads, for what follows it: the
 * Mesa's speaking turns (`speakers`, the agenda item in debate) and the
 * session's progress (`progress`, a document marked projected the first
 * time it goes on screen, without an event of its own). Nothing moved
 * before the first read (`previous` undefined): the first loads fetch both
 * anyway.
 */
export function sessionLiveMoved(
  previous: SessionLivePointer | undefined,
  next: SessionLivePointer | undefined,
): { speakers: boolean; progress: boolean } {
  if (!previous || !next) return { speakers: false, progress: false };
  const item = previous.agendaItemId !== next.agendaItemId;
  return {
    speakers: item,
    progress: item || previous.documentId !== next.documentId,
  };
}

/**
 * Who a turn is for, as one line for labels: the member's acronym and the
 * person's name when the Mesa wrote it ("CEUM (Ana Pérez)"), or whichever
 * of the two is there. Null when neither is.
 */
export function sessionTurnWho(turn: SpeakingTurnDto): string | null {
  const speaker = turn.speaker?.trim() || null;
  const member = turn.member?.acronym ?? null;
  if (member && speaker) return `${member} (${speaker})`;
  return member ?? speaker;
}

/** How long a finished turn lasted, in seconds; null when unknown. */
export function sessionTurnDuration(turn: SpeakingTurnDto): number | null {
  if (!turn.startedAt || !turn.endedAt) return null;
  return sessionElapsedSeconds(turn.startedAt, time(turn.endedAt));
}

/**
 * Amendment ids in the order the console shows them (for j/k navigation).
 * The group waiting for validation is left out: it is folded away and
 * nothing in it can be decided.
 */
export function sessionQueueOrder(
  queue: SessionQueue,
  visible: (amendment: AmendmentDto) => boolean = () => true,
): string[] {
  const ids = queue.pending.filter(visible).map((amendment) => amendment.id);
  for (const entry of queue.entries) {
    if (entry.type === "amendment") {
      if (visible(entry.amendment)) ids.push(entry.amendment.id);
    } else {
      ids.push(
        ...entry.amendments.filter(visible).map((amendment) => amendment.id),
      );
    }
  }
  return ids;
}

/**
 * The queue row the focus goes to after a decision taken there (ACC-4): the
 * amendment's own, or the next one still shown when «Ocultar decididas» hid
 * it; null when none follows.
 */
export function sessionRowAfterDecision(
  order: readonly string[],
  shown: readonly string[],
  id: string,
): string | null {
  if (shown.includes(id)) return id;
  const at = order.indexOf(id);
  if (at === -1) return null;
  return order.slice(at + 1).find((other) => shown.includes(other)) ?? null;
}

// Lapse suggestions ----------------------------------------------------------

export interface SessionLapseOffer {
  /** Undecided amendments the Mesa may want to mark as lapsed. */
  lapse: string[];
}

function unique(ids: string[]): string[] {
  return [...new Set(ids)];
}

/**
 * Statuses of an amendment that no longer goes on, after which those that
 * depend on it may lapse (SES-14): rejected, withdrawn, lapsed, or
 * declared inadmissible.
 */
export const SESSION_LAPSE_DROPPED: ReadonlySet<AmendmentDto["status"]> =
  new Set<AmendmentDto["status"]>([
    "rejected",
    "withdrawn",
    "lapsed",
    "inadmissible",
  ]);

/**
 * What to offer after deciding `target`. Changing the same text is no
 * reason to lapse: the next amendment is debated over the text as it
 * stands, and where approved ones collide the Mesa words the passage
 * (user's decisions of 2026-11-19). Only what is linked by hand is offered:
 * - approved: undecided amendments linked as incompatible, duplicate, or
 *   subsumed by it;
 * - rejected, withdrawn, lapsed or declared inadmissible (it no longer goes
 *   on, SESSION_LAPSE_DROPPED): undecided amendments that depend on it, or
 *   are a consequence of it.
 * The server's `warnings.incompatible` are merged in. A transactional's own
 * sources are never offered: approving it already marks them transacted.
 */
export function sessionLapseOffer(
  target: AmendmentDto,
  list: AmendmentDto[],
  relations: RelationDto[],
  warnings: ApprovalWarnings | null = null,
): SessionLapseOffer {
  const byId = new Map(list.map((amendment) => [amendment.id, amendment]));
  const excluded = new Set([target.id, ...target.sourceIds]);
  // Amendments the Secretaría has not validated are not the Mesa's yet, and
  // late ones the assembly has not agreed to treat cannot be decided.
  const undecided = (id: string) => {
    const amendment = byId.get(id);
    return (
      !excluded.has(id) && amendment !== undefined && isSessionOpen(amendment)
    );
  };

  if (SESSION_LAPSE_DROPPED.has(target.status)) {
    const dependants = relations
      .filter(
        (relation) =>
          relation.toId === target.id &&
          (relation.kind === "depends_on" ||
            relation.kind === "consequence_of"),
      )
      .map((relation) => relation.fromId);
    return { lapse: unique(dependants.filter(undecided)) };
  }
  if (target.status !== "approved") return { lapse: [] };

  const linked = relations.flatMap((relation) => {
    const other =
      relation.fromId === target.id
        ? relation.toId
        : relation.toId === target.id
          ? relation.fromId
          : null;
    if (!other) return [];
    if (relation.kind === "incompatible" || relation.kind === "duplicate") {
      return [other];
    }
    // "A subsumed_by target": A is absorbed by what was just approved.
    if (relation.kind === "subsumed_by" && relation.toId === target.id) {
      return [other];
    }
    return [];
  });

  return {
    lapse: unique([...linked, ...(warnings?.incompatible ?? [])]).filter(
      undecided,
    ),
  };
}

/**
 * What to offer after declaring `ids` inadmissible together (SES-14): the
 * undecided amendments that depend on any of them, in one offer. The
 * admission answer carries no amendments, and the list may not have caught
 * up yet, so each is taken as inadmissible here and none of them is ever
 * offered.
 */
export function sessionInadmissionLapseOffer(
  ids: readonly string[],
  list: AmendmentDto[],
  relations: RelationDto[],
): SessionLapseOffer {
  const inadmitted = new Set(ids);
  const lapse = new Set<string>();
  for (const id of inadmitted) {
    const amendment = list.find((item) => item.id === id);
    if (!amendment) continue;
    const offer = sessionLapseOffer(
      { ...amendment, status: "inadmissible" },
      list,
      relations,
    );
    for (const other of offer.lapse) {
      if (!inadmitted.has(other)) lapse.add(other);
    }
  }
  return { lapse: [...lapse] };
}

// Bulk assent ----------------------------------------------------------------

export type SessionAssentSkipReason =
  | "acceptances"
  | "transactional_pending"
  | "overlap_approved"
  | "transactional_clash"
  | "overlap_candidate";

export interface SessionAssentPlan {
  ready: AmendmentDto[];
  /**
   * The ready ones the main presenter has not accepted, which only a
   * selection of the Mesa brings in: their row says «sin aceptar».
   */
  notAccepted: string[];
  skipped: {
    amendment: AmendmentDto;
    reason: SessionAssentSkipReason;
    conflictsWith: string[];
  }[];
}

/**
 * Admitted, undecided, public amendments the document's main presenter
 * accepted, ready to be approved together by assent: the first group of the
 * debate order (amendmentAnswerRank 0), never a transactional nor one a
 * transactional replaced, which are dealt with apart (user's decision of
 * 2026-11-20). Skipped and reported,
 * in this order of precedence:
 * - transactionals still missing an acceptance;
 * - amendments with a pending transactional over them
 *   (sessionPendingTransactionalIds): approving one would withdraw it, and
 *   the room debates the transactional first;
 * - amendments that would collide with an approved one;
 * - amendments that collide with a transactional still to be decided and
 *   left out of the batch (waiting for its main authors or the Secretaría,
 *   or skipped above): approving them would leave it without its text;
 * - amendments that collide with an earlier one of the batch.
 * A transactional skipped for the last two reasons does not count as left
 * out for the others: the first that collides keeps its place.
 *
 * With `selectedIds` (the bloc the Mesa picks, user's decision of
 * 2026-11-19) the candidates are those instead, accepted or not, with the
 * same exclusions; one no longer open (decided from another console) is
 * left out without a word.
 */
export function sessionAssentPlan(
  list: AmendmentDto[],
  selectedIds?: readonly string[],
): SessionAssentPlan {
  const sorted = sortSessionAmendments(list);
  const byId = new Map(list.map((amendment) => [amendment.id, amendment]));
  const approved = sorted.filter(
    (amendment) => amendment.status === "approved" && amendment.ops.length > 0,
  );
  const selected = selectedIds ? new Set(selectedIds) : null;
  // Private ones are left out: the server refuses to decide them.
  const candidates = sorted.filter(
    (amendment) =>
      isSessionBlocCandidate(amendment) &&
      (selected
        ? selected.has(amendment.id)
        : amendmentAnswerRank(amendment) === 0),
  );

  const skipped: SessionAssentPlan["skipped"] = [];
  // Meeting approved text, or another of the batch, in any way the Mesa
  // would word (amendmentsMeet): those are debated one by one.
  const collides = (a: AmendmentOp[], b: AmendmentOp[]) =>
    a.length > 0 && b.length > 0 && amendmentsMeet(a, b);
  const collidingIds = (amendment: AmendmentDto, others: AmendmentDto[]) =>
    others
      .filter(
        (other) =>
          other.id !== amendment.id && collides(amendment.ops, other.ops),
      )
      .map((other) => other.id);

  // First what each candidate is on its own.
  const eligible: AmendmentDto[] = [];
  for (const amendment of candidates) {
    if (sessionMissingAcceptances(amendment) > 0) {
      skipped.push({ amendment, reason: "acceptances", conflictsWith: [] });
      continue;
    }
    const pending = sessionPendingTransactionalIds(amendment, byId);
    if (pending.length > 0) {
      skipped.push({
        amendment,
        reason: "transactional_pending",
        conflictsWith: pending,
      });
      continue;
    }
    const withApproved = collidingIds(amendment, approved);
    if (withApproved.length > 0) {
      skipped.push({
        amendment,
        reason: "overlap_approved",
        conflictsWith: withApproved,
      });
      continue;
    }
    eligible.push(amendment);
  }

  // Then against what stays out and what is already in.
  const eligibleIds = new Set(eligible.map((amendment) => amendment.id));
  const openTransactionals = sorted.filter(
    (amendment) =>
      amendment.kind === "transactional" &&
      amendment.status === "submitted" &&
      !eligibleIds.has(amendment.id) &&
      sessionTransactionalRejectors(amendment).length === 0 &&
      // One that can no longer go ahead has no text left to protect.
      !isSessionSuperseded(amendment, byId),
  );
  const ready: AmendmentDto[] = [];
  for (const amendment of eligible) {
    const withOpen = collidingIds(amendment, openTransactionals);
    if (withOpen.length > 0) {
      skipped.push({
        amendment,
        reason: "transactional_clash",
        conflictsWith: withOpen,
      });
      continue;
    }
    const withReady = collidingIds(amendment, ready);
    if (withReady.length > 0) {
      skipped.push({
        amendment,
        reason: "overlap_candidate",
        conflictsWith: withReady,
      });
      continue;
    }
    ready.push(amendment);
  }

  // Reported in text order, as the candidates came.
  const order = new Map(
    candidates.map((amendment, index) => [amendment.id, index]),
  );
  skipped.sort(
    (a, b) =>
      (order.get(a.amendment.id) ?? 0) - (order.get(b.amendment.id) ?? 0),
  );
  const notAccepted = ready
    .filter((amendment) => amendment.position?.position !== "accept")
    .map((amendment) => amendment.id);
  return { ready, notAccepted, skipped };
}

/**
 * The Mesa may put it in a bloc (user's decision of 2026-11-19): admitted,
 * validated, public and still undecided, whatever the main presenter
 * answered. The same amendments sessionAssentPlan takes as candidates,
 * without asking for an acceptance.
 */
export function isSessionBlocCandidate(amendment: AmendmentDto): boolean {
  return isSessionOpen(amendment) && amendment.publishedAt !== null;
}

/**
 * A bloc selection after a click on one of its rows: the row alone toggles
 * it; with shift, every row from the last one clicked (`anchor`) to this
 * one takes the state this one gets, in the order of `order` (the
 * selectable rows as the queue lists them).
 */
export function sessionBlocToggle(
  selection: readonly string[],
  order: readonly string[],
  id: string,
  options: { anchor: string | null; range: boolean },
): string[] {
  const selecting = !selection.includes(id);
  const from = options.anchor ? order.indexOf(options.anchor) : -1;
  const to = order.indexOf(id);
  const ids =
    options.range && from !== -1 && to !== -1
      ? order.slice(Math.min(from, to), Math.max(from, to) + 1)
      : [id];
  if (!selecting) return selection.filter((other) => !ids.includes(other));
  const next = [...selection];
  for (const other of ids) if (!next.includes(other)) next.push(other);
  return next;
}

/** A decision the console sends in one click (or one key). */
export type SessionSettleAction =
  | "assent"
  | "formal"
  | "withdraw"
  | "lapse"
  | "incorporate";

export interface SessionSettleConfirm {
  /**
   * What the title says: the amendment is not the one in debate, or a
   * pending transactional is over it.
   */
  title: "not_debated" | "transactional";
  /** The sentences of the description, in order. */
  parts: ("not_debated" | "transactional")[];
  color: "primary" | "warning";
}

/**
 * Whether a one-click decision asks first, and with which sentences: when
 * it was taken by key on an amendment that is not the one in debate, and
 * when a pending transactional over the amendment would be withdrawn by
 * it (sessionPendingTransactionalIds). Both make one dialog, never two in a
 * row. Null when nothing needs asking.
 */
export function sessionSettleConfirm(input: {
  notDebated: boolean;
  pendingTransactionals: number;
}): SessionSettleConfirm | null {
  const transactional = input.pendingTransactionals > 0;
  if (!input.notDebated && !transactional) return null;
  const parts: SessionSettleConfirm["parts"] = [];
  if (input.notDebated) parts.push("not_debated");
  if (transactional) parts.push("transactional");
  return {
    title: input.notDebated ? "not_debated" : "transactional",
    parts,
    color: transactional ? "warning" : "primary",
  };
}

// Consolidated preview -------------------------------------------------------

export interface SessionConsolidatedPreview extends ApprovedConsolidation {
  /** Approved amendments with text, in the order they were applied. */
  order: string[];
}

/** Approved amendments with text, in approval order (inApprovalOrder). */
function approvedInputs(list: AmendmentDto[]): AmendmentInput[] {
  return inApprovalOrder(
    list.filter(
      (amendment) =>
        amendment.status === "approved" && amendment.ops.length > 0,
    ),
  ).map((amendment) => ({ id: amendment.id, ops: amendment.ops }));
}

/**
 * The text as it stands: the base with every approved amendment applied in
 * approval order and the Mesa's wordings, as the final vote does
 * (consolidateApproved).
 */
export function sessionConsolidatedPreview(
  base: Block[],
  list: AmendmentDto[],
  wordings: readonly PassageWordingInput[] = [],
): SessionConsolidatedPreview {
  const inputs = approvedInputs(list);
  return {
    ...consolidateApproved(base, inputs, { wordings }),
    order: inputs.map((input) => input.id),
  };
}

/**
 * sessionConsolidatedPreview, worked out again only when what it depends
 * on changed (MES-5): the base version (by id, or by the blocks themselves
 * without one), exactly what it applies (approvedInputs: the approved
 * amendments with text, by id and changes, in approval order) and the
 * Mesa's wordings. Every reload of the document or the list builds new
 * arrays with the same content: those give back the same preview, so
 * nothing that reads it runs again.
 */
export function sessionPreviewMemo(): (
  base: Block[],
  baseId: string | null,
  list: AmendmentDto[],
  wordings?: readonly PassageWordingInput[],
) => SessionConsolidatedPreview {
  let last: {
    base: Block[] | string;
    key: string;
    value: SessionConsolidatedPreview;
  } | null = null;
  return (base, baseId, list, wordings = []) => {
    const baseKey = baseId ?? base;
    const key = JSON.stringify([approvedInputs(list), wordings]);
    if (last && last.base === baseKey && last.key === key) return last.value;
    const value = sessionConsolidatedPreview(base, list, wordings);
    last = { base: baseKey, key, value };
    return value;
  };
}

/**
 * What approving an undecided amendment does to the approved text
 * (approvalImpact): the passage it would share with approved ones, as it
 * reads now and as it would read. Null when it meets none.
 */
export function sessionApprovalImpact(
  base: Block[],
  list: AmendmentDto[],
  target: AmendmentDto,
  wordings: readonly PassageWordingInput[] = [],
): ApprovalImpact | null {
  if (target.status !== "submitted" || target.ops.length === 0) return null;
  const approved = approvedInputs(list);
  // Most amendments meet none: no need to consolidate the text twice.
  if (!approved.some((other) => amendmentsMeet(other.ops, target.ops))) {
    return null;
  }
  return approvalImpact(
    base,
    approved,
    { id: target.id, ops: target.ops },
    wordings,
  );
}

export interface SessionWordingSeed {
  /** The base blocks from the passage's first block to its last. */
  basePassage: Block[];
  /** The base block right before them, null at the start. */
  anchorBefore: string | null;
  /** The passage as the text reads it now, to start editing from. */
  seed: Block[];
}

/**
 * What the Mesa edits to word a passage: the base it is written against
 * and the passage as it reads now (the automatic proposal, a deletion that
 * wins, or the wording already set).
 */
export function sessionWordingSeed(
  base: Block[],
  preview: Pick<ApprovedConsolidation, "annotated" | "blocks">,
  passage: Pick<Passage, "blockIds">,
): SessionWordingSeed {
  const wanted = new Set(passage.blockIds);
  const positions = base
    .map((block, i) => (wanted.has(block.id) ? i : -1))
    .filter((i) => i >= 0);
  const first = Math.min(...positions);
  const last = Math.max(...positions);
  const shown = new Set(
    passageFragment(preview.annotated, passage.blockIds)
      .filter((block) => block.status !== "deleted")
      .map((block) => block.id),
  );
  return {
    basePassage: positions.length > 0 ? base.slice(first, last + 1) : [],
    anchorBefore: first > 0 ? base[first - 1]!.id : null,
    seed: preview.blocks.filter((block) => shown.has(block.id)),
  };
}

// Transactional composer -----------------------------------------------------

/**
 * The starting text of a transactional and whether it was edited: one
 * implementation for the Mesa's composer and the members'
 * (shared/utils/content/transactionalSeed.ts). The composers import it from
 * there; these names, and sessionSameIds and sessionSameBlocks, stay only
 * for the tests that still use them.
 */
export type SessionTransactionalSeed = TransactionalSeed;
export const sessionTransactionalSeed = transactionalSeed;

/** Same ids, in any order and ignoring repeats (sameIdSet). */
export const sessionSameIds = sameIdSet;

/**
 * Whether two block lists hold the same text and formatting, ids left out
 * (sameBlockContent). Tells whether the Mesa has edited a transactional
 * draft.
 */
export const sessionSameBlocks = sameBlockContent;

export interface SessionParty {
  member: MemberRef;
  /** The sources it is the main author of, in the order given. */
  sourceIds: string[];
}

/**
 * Parties that must accept a transactional before it replaces its sources:
 * the main author of each source (amendmentMainAuthor), once each, in the
 * order of the sources. With the document's amendments (`byId`), a source
 * that is itself a transactional counts by what it combines, down to the
 * originals, as the server asks (user's decision of 2026-11-20). A preview
 * for the composer: once the transactional exists, its `acceptances` are
 * what counts.
 */
export function sessionTransactionalParties(
  sources: AmendmentDto[],
  byId?: ReadonlyMap<string, AmendmentDto>,
): SessionParty[] {
  const parties = new Map<string, SessionParty>();
  const visited = new Set<string>();
  const visit = (source: AmendmentDto) => {
    if (visited.has(source.id)) return;
    visited.add(source.id);
    if (
      byId &&
      source.kind === "transactional" &&
      source.sourceIds.length > 0
    ) {
      for (const id of source.sourceIds) {
        const original = byId.get(id);
        if (original) visit(original);
      }
      return;
    }
    const main = amendmentMainAuthor(source);
    if (!main) return;
    const party = parties.get(main.id);
    if (party) party.sourceIds.push(source.id);
    else parties.set(main.id, { member: main, sourceIds: [source.id] });
  };
  sources.forEach(visit);
  return [...parties.values()];
}

/**
 * The sources of a transactional a party answers for: those whose main
 * author it is (amendmentMainAuthor, the rule transactionalPartySources
 * reads too). Sources not loaded are left out.
 */
export function sessionPartySourceIds(
  transactional: AmendmentDto,
  memberId: string,
  byId: ReadonlyMap<string, AmendmentDto>,
): string[] {
  return transactional.sourceIds.filter((id) => {
    const source = byId.get(id);
    return source !== undefined && amendmentMainAuthor(source)?.id === memberId;
  });
}

// Votes ----------------------------------------------------------------------

/**
 * A blank vote form: no counts yet, on `method` (the form's default,
 * defaultVoteMethod; a show of hands when none is given). `present` is the
 * latest headcount's, when majorities are on the members present.
 */
export function sessionEmptyVote(
  majority: Majority,
  present: number | null = null,
  method: VoteMethod = "show_of_hands",
): VoteInput {
  return {
    method,
    inFavor: 0,
    against: 0,
    abstentions: 0,
    blank: 0,
    invalid: 0,
    notCast: 0,
    present,
    majority,
    note: null,
  };
}

/**
 * The vote the server will count: the server's own rule,
 * withHeadcountPresent (shared/utils/headcount.ts, which fillPresent uses
 * too; ARQ-29). With majorities on the members present and the field left
 * empty, the latest headcount's `present`; a typed figure, zero included,
 * stays. Assent carries no counts. Without a headcount (none yet, or not
 * loaded) nothing is filled.
 */
export function sessionFillPresent(
  vote: VoteInput,
  headcount: { present: number } | null | undefined,
  settings: Pick<AssemblySettings, "denominator">,
): VoteInput {
  return withHeadcountPresent(vote, headcount, settings);
}

/**
 * The voters of a roll call being called in the vote between alternatives:
 * the latest headcount's voting delegations while the method is a roll call
 * and there are any, else null, so leaving the roll call (or a headcount
 * with nobody voting) gives the count's figure back in
 * sessionAlternativesBase; nothing the roll call showed is kept.
 */
export function sessionRollCallPresent(
  method: Exclude<VoteMethod, "assent">,
  headcount:
    | { entries: Parameters<typeof rollCallVoters>[0] }
    | null
    | undefined,
): number | null {
  if (method !== "roll_call" || !headcount) return null;
  return rollCallVoters(headcount.entries).length || null;
}

/**
 * A roll call's ballots of the delegations still voting, once the headcount
 * is corrected under it: the ballot of a delegation that left the count (or
 * no longer votes) has no row to show it, and the server refuses it
 * (roll_call_mismatch) on every retry. The same array when nothing goes.
 */
export function sessionRollCallKept<T extends { memberId: string }>(
  ballots: T[],
  voters: readonly { memberId: string }[],
): T[] {
  const ids = new Set(voters.map((voter) => voter.memberId));
  const kept = ballots.filter((ballot) => ids.has(ballot.memberId));
  return kept.length === ballots.length ? ballots : kept;
}

/**
 * The headcount a roll call is called from (owner's decision of
 * 2026-12-08): it is pinned at the first mark, so a newer count never
 * changes the rows mid-list. The latest when nothing is pinned or the pin
 * is the latest (a correction keeps the id, and for everyone but the Mesa
 * only `latest` carries entries); otherwise the listed count (the Mesa gets
 * every one whole), then the copy the form kept; the latest as a last
 * resort.
 */
export function sessionRollCallHeadcount<
  T extends { id: string; entries: readonly unknown[] },
>(input: {
  calledFrom: string | null | undefined;
  latest: T | null | undefined;
  headcounts?: readonly T[] | null;
  kept?: T | null;
}): T | null | undefined {
  const { calledFrom, latest } = input;
  if (!calledFrom || latest?.id === calledFrom) return latest;
  const listed = input.headcounts?.find(
    (count) => count.id === calledFrom && count.entries.length > 0,
  );
  if (listed) return listed;
  if (input.kept?.id === calledFrom) return input.kept;
  return latest;
}

/**
 * A newer headcount was taken after the roll was pinned: the form offers
 * to call it, and the server refuses the old one
 * (roll_call_headcount_changed).
 */
export function sessionRollCallStale(
  calledFrom: string | null | undefined,
  latest: { id: string } | null | undefined,
): boolean {
  return Boolean(calledFrom && latest && latest.id !== calledFrom);
}

/**
 * The amendments of a vote between alternatives decided meanwhile from
 * elsewhere (another console, the control sheet): those still known and no
 * longer `submitted`, in the dialog's order. One missing from the list is
 * left out, as SessionVoteDialog leaves out a missing amendment (CON-12).
 */
export function sessionAlternativesDecided(
  ids: readonly string[],
  byId: ReadonlyMap<string, { status: string }>,
): string[] {
  return ids.filter((id) => {
    const amendment = byId.get(id);
    return amendment !== undefined && amendment.status !== "submitted";
  });
}

/**
 * The members present of a vote between alternatives (M-118), never typed,
 * as in every vote form (user's decision of 2026-11-18): to change them the
 * Mesa corrects the headcount. `shown` is the figure on screen: a roll
 * call's voters, else the latest count's (null without one). `counted` is
 * what the server stores and counts the majority on, so the preview gives
 * its result: a roll call's voters whatever the denominator (the server
 * takes them from the ballots), else the count's figure only with
 * majorities on the members present (sessionFillPresent, as fillPresent in
 * withHeadcount). The form sends no `present`.
 */
export function sessionAlternativesBase(input: {
  method: Exclude<VoteMethod, "assent">;
  /** The voters of a roll call being called (its ballots' length), else null. */
  rollCallPresent: number | null;
  headcount: { present: number } | null | undefined;
  settings: Pick<AssemblySettings, "denominator">;
}): { shown: number | null; counted: number | null } {
  if (input.rollCallPresent !== null) {
    return { shown: input.rollCallPresent, counted: input.rollCallPresent };
  }
  return {
    shown: input.headcount?.present ?? null,
    counted:
      sessionFillPresent(
        { method: input.method, present: null },
        input.headcount,
        input.settings,
      ).present ?? null,
  };
}

/**
 * The outcome the server will compute for a vote, for the live preview and
 * the confirmation: with `headcount` (the latest one), an empty "present"
 * field counts on it, as the server will (sessionFillPresent).
 */
export function sessionVoteOutcome(
  vote: VoteInput,
  settings: Pick<AssemblySettings, "denominator" | "tieRule">,
  headcount?: { present: number } | null,
): VoteOutcome {
  const counted = sessionFillPresent(vote, headcount, settings);
  return computeVoteOutcome(
    {
      inFavor: counted.inFavor ?? 0,
      against: counted.against ?? 0,
      abstentions: counted.abstentions ?? 0,
      blank: counted.blank ?? 0,
      invalid: counted.invalid ?? 0,
      present: counted.present ?? null,
    },
    counted.majority ?? "simple",
    settings,
  );
}

/** A vote the server would refuse: a tie to repeat or impossible counts. */
export function isSessionVoteBlocked(outcome: VoteOutcome): boolean {
  return outcome.result === "tie" || outcome.inconsistent;
}

/** Ballots cast: in favour, against, abstentions, blank and invalid. */
export function sessionVoteCast(vote: VoteInput): number {
  return (
    (vote.inFavor ?? 0) +
    (vote.against ?? 0) +
    (vote.abstentions ?? 0) +
    (vote.blank ?? 0) +
    (vote.invalid ?? 0)
  );
}

/**
 * Whether a vote form can be recorded: some ballots were counted (an empty
 * form must not record a rejection by accident) and the server would accept it.
 */
export function isSessionVoteReady(
  vote: VoteInput,
  outcome: VoteOutcome,
): boolean {
  return sessionVoteCast(vote) > 0 && !isSessionVoteBlocked(outcome);
}

/**
 * Whether the final vote on a text can be recorded. Assent (minutes, texts
 * nobody opposes) carries no counts and approves; any other method needs a
 * count the server would accept.
 */
export function isSessionFinalVoteReady(
  vote: VoteInput,
  outcome: VoteOutcome,
): boolean {
  return vote.method === "assent" || isSessionVoteReady(vote, outcome);
}

/** The result a final vote will store: assent always approves. */
export function sessionFinalVoteResult(
  vote: VoteInput,
  outcome: VoteOutcome,
): VoteOutcome["result"] {
  return vote.method === "assent" ? "approved" : outcome.result;
}

/**
 * Whether a recorded vote the console asked to put on screen did not get
 * there (CON-7): asked for (`asked`: the console held the projection's
 * control when it sent it) and the server answered `projected: false`, as
 * after a restart, before the console learns it lost the control. A server
 * that does not send `projected` (an earlier release) is never read as a
 * miss, nor is a vote the console did not ask to project.
 */
export function sessionVoteMissedScreen(
  asked: boolean,
  projected: boolean | undefined,
): boolean {
  return asked && projected === false;
}

/**
 * Counts without empty fields, so the request carries what was typed: the
 * ballots the method takes (blank and invalid only in a secret vote,
 * abstentions in any other) and those who cast nothing. Assent has no
 * counts, present members or majority: only the method, the note and
 * whether it was unanimous (an agenda item's vote and a document's final
 * vote take it). No other
 * method carries unanimity.
 */
export function sessionCleanVote(vote: VoteInput): VoteInput {
  const clean: VoteInput = { method: vote.method };
  if (vote.method === "assent") {
    const note = vote.note?.trim();
    if (note) clean.note = note;
    if (vote.unanimous === true) clean.unanimous = true;
    return clean;
  }
  for (const key of [...ballotKeysOf(vote.method), "notCast"] as const) {
    const value = vote[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      clean[key] = Math.max(0, Math.trunc(value));
    }
  }
  if (typeof vote.present === "number" && Number.isFinite(vote.present)) {
    clean.present = Math.max(0, Math.trunc(vote.present));
  }
  if (vote.majority) clean.majority = vote.majority;
  // A registered vote carries each delegation's ballot (2026-11-21).
  if (vote.method === "roll_call" && (vote.ballots?.length ?? 0) > 0) {
    clean.ballots = vote.ballots!.map((ballot) => ({
      memberId: ballot.memberId,
      choice: ballot.choice,
      ...(ballot.choice === "option" ? { option: ballot.option ?? 0 } : {}),
    }));
    if (vote.rollCallHeadcountId) {
      clean.rollCallHeadcountId = vote.rollCallHeadcountId;
    }
  }
  const note = vote.note?.trim();
  if (note) clean.note = note;
  return clean;
}

/**
 * The headcount a counted vote's form shows, as `expectedHeadcountId`
 * (CON-3): its id, or null when none was taken; undefined (nothing sent,
 * nothing checked) while the console has not read the counts, for assent
 * and for a registered vote with ballots, which `rollCallHeadcountId`
 * covers. The server only checks it when the latest count is the base.
 */
export function sessionVoteExpectedHeadcount(
  vote: Pick<VoteInput, "method" | "ballots">,
  headcount: { id: string } | null | undefined,
): string | null | undefined {
  if (headcount === undefined || vote.method === "assent") return undefined;
  if (vote.method === "roll_call" && (vote.ballots?.length ?? 0) > 0) {
    return undefined;
  }
  return headcount?.id ?? null;
}

/** The vote with `expectedHeadcountId` when it carries one. */
export function sessionWithExpectedHeadcount<T extends VoteInput>(
  vote: T,
  headcount: { id: string } | null | undefined,
): T {
  const expected = sessionVoteExpectedHeadcount(vote, headcount);
  return expected === undefined
    ? vote
    : { ...vote, expectedHeadcountId: expected };
}

// Agenda item votes ----------------------------------------------------------

/** The votes on one agenda item, voided ones too, in the order given. */
export function sessionItemVotes(
  votes: readonly VoteDto[],
  itemId: string,
): VoteDto[] {
  return votes.filter(
    (vote) => vote.subjectType === "agenda_item" && vote.subjectId === itemId,
  );
}

/** What «Ahora en debate» offers for an agenda item's own vote. */
export interface SessionItemVotePlan {
  /**
   * The item takes a vote of its own: it is not a container and none of its
   * documents is voted (itemHasVotedDocuments, the server's rule).
   */
  takesVote: boolean;
  /** The vote on the item in force (latestItemVote), when it takes one. */
  vote: VoteDto | null;
  /** A vote can be recorded now: the assembly is convened or in session. */
  canRecord: boolean;
  /** A vote can be voided or its unanimity changed: not once closed. */
  canChange: boolean;
  /**
   * «Se vota el punto» and no vote in force: recording it is the next step
   * (the console's main action).
   */
  pending: boolean;
}

/** Assembly statuses in which the server records a vote. */
const ITEM_VOTE_STATUSES: readonly AssemblyStatus[] = [
  "convened",
  "in_session",
];

/**
 * The plan of an agenda item's own vote. `documents` are every document of
 * the item the Mesa receives, whatever their status: drafts and withdrawn or
 * postponed ones never make it voted through its documents. The server also
 * counts documents the Mesa does not receive, so it may still refuse (422
 * `item_has_voted_documents`).
 */
export function sessionItemVotePlan(
  row: {
    item: Pick<AgendaItemDto, "id" | "voted" | "acceptsSubmissions">;
    documents: readonly { voted: boolean; status: DocumentStatus }[];
  },
  votes: readonly VoteDto[],
  assemblyStatus: AssemblyStatus | null | undefined,
): SessionItemVotePlan {
  const takesVote = itemTakesOwnVote(row.item, row.documents);
  const vote = takesVote
    ? latestItemVote(sessionItemVotes(votes, row.item.id))
    : null;
  const open =
    assemblyStatus != null && ITEM_VOTE_STATUSES.includes(assemblyStatus);
  return {
    takesVote,
    vote,
    canRecord: takesVote && open,
    canChange: assemblyStatus != null && assemblyStatus !== "closed",
    pending: takesVote && open && row.item.voted && vote === null,
  };
}

/**
 * The candidates an item's election proposes (user's decision of
 * 2026-11-21): an election point is voted as a whole, among its
 * candidacies or venues (ENM-7), never one sub-item at a time. Each
 * sub-item holding a published candidacy or venue is one, named by its
 * title without «Candidatura:», «Candidatura a sede:» or «Sede:»
 * (ELECTION_ENTRY_TITLE_PREFIX); one the room does not read by its title
 * (`unlisted`, `titleHidden`, `publicTitleHidden`) comes empty, for the
 * Mesa to name, since the names go to the projection. With no such
 * sub-item, the item's own published candidacies or venues, by their
 * titles. One voted by itself (`voted`, stored before) is never a
 * candidate. The Mesa edits them all before recording.
 */
export function sessionElectionCandidates(
  itemId: string,
  rows: readonly {
    item: Pick<
      AgendaItemDto,
      | "id"
      | "parentId"
      | "title"
      | "unlisted"
      | "titleHidden"
      | "publicTitleHidden"
    >;
    documents: readonly (Pick<
      DocumentSummaryDto,
      "kind" | "status" | "title"
    > & {
      voted?: boolean;
    })[];
  }[],
): string[] {
  // Never one voted by itself (stored before candidacies and venues stopped
  // being voted one by one): it keeps its own final vote (isElectionEntry).
  const fit = (name: string) =>
    name.trim().slice(0, ELECTION_CANDIDATE_MAX_LENGTH);
  const fromItems = rows
    .filter(
      (row) =>
        row.item.parentId === itemId && row.documents.some(isElectionEntry),
    )
    .map((row) =>
      row.item.unlisted ||
      row.item.titleHidden ||
      row.item.publicTitleHidden !== false
        ? ""
        : fit(row.item.title.replace(ELECTION_ENTRY_TITLE_PREFIX, "")),
    );
  const names =
    fromItems.length > 0
      ? fromItems
      : (rows.find((row) => row.item.id === itemId)?.documents ?? [])
          .filter(isElectionEntry)
          .map((document) =>
            fit(document.title.replace(ELECTION_ENTRY_TITLE_PREFIX, "")),
          );
  return names.slice(0, ELECTION_MAX_CANDIDATES);
}

/**
 * Whether an item's election chooses among venues only (user's decision of
 * 2026-12-09, isVenueElectionPoint, the rule the server and the agreements
 * record read): then a single venue opens by assent and may be chosen so
 * (defaultElectionMethod, electionMethodAllowed), while several open as a
 * secret ballot. A point among candidacies, or a mixed one, is not.
 */
export function sessionElectionOfVenues(
  itemId: string,
  rows: readonly {
    item: Pick<AgendaItemDto, "id" | "parentId">;
    documents: readonly (Pick<DocumentSummaryDto, "kind" | "status"> & {
      voted?: boolean;
    })[];
  }[],
): boolean {
  const byItem = new Map(rows.map((row) => [row.item.id, row.documents]));
  return isVenueElectionPoint(
    itemId,
    rows.map((row) => row.item),
    (id) => byItem.get(id) ?? [],
  );
}

// Agenda ---------------------------------------------------------------------

export interface SessionAgendaRow {
  item: AgendaItemDto;
  depth: number;
  /**
   * Visible numbering, e.g. "2.1". Null for an item that is not in the
   * agenda for everyone yet (`unlisted`).
   */
  number: string | null;
  documents: DocumentSummaryDto[];
}

/**
 * The agenda tree flattened depth-first, with its numbering (the shared
 * rule, numberAgendaItems) and the documents of each item. Items whose
 * parent is missing or caught in a cycle are treated as roots.
 */
export function buildSessionAgendaRows(
  items: AgendaItemDto[],
  documents: DocumentSummaryDto[],
): SessionAgendaRow[] {
  const children = agendaChildGroups(items);
  const numbers = numberAgendaItems(items);
  const docsByItem = new Map<string, DocumentSummaryDto[]>();
  for (const document of documents) {
    const list = docsByItem.get(document.agendaItemId) ?? [];
    list.push(document);
    docsByItem.set(document.agendaItemId, list);
  }

  const rows: SessionAgendaRow[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const item of children.get(parent) ?? []) {
      rows.push({
        item,
        depth,
        number: numbers.get(item.id) ?? null,
        documents: docsByItem.get(item.id) ?? [],
      });
      walk(item.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

/**
 * A document of the agenda the Secretaría has not published yet (a draft,
 * or presented and not validated; isUnpublishedDocumentStatus): the
 * console marks it «Sin publicar».
 */
export function isSessionDocumentUnpublished(document: {
  status: DocumentSummaryDto["status"];
}): boolean {
  return isUnpublishedDocumentStatus(document.status);
}

/**
 * Why «Debatir» on a document of the agenda is refused, as the i18n key of
 * the server's reason, or null when it is not. Only a public document is
 * debated (UXS-8, user's decision of 2026-12-08; isPublicDocumentStatus,
 * the server's rule, which answers 409 `document_not_published` or
 * `document_withdrawn`). Only the console in control is refused: without
 * control «Debatir» moves this console's own cursor and puts nothing on
 * screen (moveDebate), as requestDebate does with private amendments. One
 * already under debate is not refused either: pressing it again changes
 * nothing, and moving off it or clearing it always works.
 */
export function sessionDocumentDebateRefusal(
  document: { id: string; status: DocumentSummaryDto["status"] },
  debatedDocumentId: string | null,
  inControl: boolean,
): string | null {
  if (!inControl || document.id === debatedDocumentId) return null;
  if (isPublicDocumentStatus(document.status)) return null;
  return document.status === "withdrawn"
    ? "common.errors.documentWithdrawn"
    : "common.errors.documentNotPublished";
}

/**
 * Whether moving the debate from one agenda item to another leaves a vote
 * unrecorded (user's decision of 2026-11-20), so the console in control
 * asks first: the item left waits for a vote (`awaiting`, the control
 * sheet's rule) and the one reached is neither under it nor above it.
 * Moving inside the item (to one of its sub-items or documents, or back
 * up to it) keeps the vote at hand; ending the debate leaves it.
 */
export function sessionLeavesPendingVote(
  items: readonly { id: string; parentId: string | null }[],
  awaiting: (itemId: string) => boolean,
  fromId: string | null,
  toId: string | null,
): boolean {
  if (!fromId || fromId === toId || !awaiting(fromId)) return false;
  if (!toId) return true;
  const parentOf = new Map(items.map((item) => [item.id, item.parentId]));
  const isUnder = (id: string, ancestor: string): boolean => {
    const seen = new Set<string>();
    let current = parentOf.get(id) ?? null;
    while (current && !seen.has(current)) {
      if (current === ancestor) return true;
      seen.add(current);
      current = parentOf.get(current) ?? null;
    }
    return false;
  };
  return !isUnder(toId, fromId) && !isUnder(fromId, toId);
}
