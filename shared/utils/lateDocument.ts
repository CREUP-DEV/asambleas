import {
  LATE_DOCUMENT_DECISION_KINDS,
  type DecisionKind,
  type DocumentKind,
  type LateDocumentDecision,
  type LateDocumentDecisionKind,
  type VoteResult,
} from "../constants/domain";
import { lateNeedsAssembly } from "./documentDeadline";

/**
 * The assembly's decision on a document that came in late (owner's decision
 * of 2026-12-16; UXS-5, docs/documents.md «Late documents»): the Mesa
 * records from the console whether it is treated («Tratarlo») or not («No
 * tratarlo»), by itself, by assent or by a vote, as it does for late
 * amendments. Pure: the server's writer (lateDocumentAdmission.ts), the
 * summaries and the console read it.
 */

/** Whether a decision names a late document instead of amendments. */
export function isLateDocumentDecisionKind(
  kind: DecisionKind | string,
): kind is LateDocumentDecisionKind {
  return (LATE_DOCUMENT_DECISION_KINDS as readonly string[]).includes(kind);
}

/** The decision kind a request for «Tratarlo» or «No tratarlo» records. */
export function lateDocumentDecisionKind(
  decision: LateDocumentDecision,
): LateDocumentDecisionKind {
  return decision === "treated"
    ? "admit_late_document"
    : "inadmission_document";
}

/**
 * What a recorded decision made of the document: what it proposed, unless
 * a vote on it did not pass, which means the opposite (as a failed vote to
 * admit late amendments leaves them not admitted).
 */
export function lateDocumentOutcome(
  kind: LateDocumentDecisionKind,
  voteResult: VoteResult | null,
): LateDocumentDecision {
  const proposed: LateDocumentDecision =
    kind === "admit_late_document" ? "treated" : "not_treated";
  if (voteResult === null || voteResult === "approved") return proposed;
  return proposed === "treated" ? "not_treated" : "treated";
}

/**
 * The decision in force: the latest one recorded (by `decidedAt`, then id),
 * since a mistaken one is corrected with another, recorded too. Null when
 * there is none.
 */
export function latestLateDocumentDecision(
  decisions: readonly {
    id: string;
    kind: LateDocumentDecisionKind;
    voteResult: VoteResult | null;
    decidedAt: Date | string;
  }[],
): LateDocumentDecision | null {
  let latest: (typeof decisions)[number] | null = null;
  for (const decision of decisions) {
    if (
      !latest ||
      new Date(decision.decidedAt).getTime() >
        new Date(latest.decidedAt).getTime() ||
      (new Date(decision.decidedAt).getTime() ===
        new Date(latest.decidedAt).getTime() &&
        decision.id > latest.id)
    ) {
      latest = decision;
    }
  }
  return latest ? lateDocumentOutcome(latest.kind, latest.voteResult) : null;
}

/**
 * Whether a late document gets the assembly's decision on treating it at
 * all: it is put to a final vote (`voted`), which is what the decision
 * holds back, and it is not a report (lateNeedsAssembly). A candidacy, a
 * venue or an «other» document is not voted by itself (an election of its
 * item decides on candidacies and venues), so it gets none and its late
 * mark stays as it was (owner's decision of 2026-12-17).
 */
export function lateDecisionApplies(document: {
  kind: DocumentKind;
  voted: boolean;
}): boolean {
  return document.voted && lateNeedsAssembly(document.kind);
}

/**
 * Whether the assembly still has to decide on treating this document: it
 * came in late (DocumentSummaryDto.late), the decision applies to it
 * (lateDecisionApplies), and it has no final vote and no decision yet.
 * `lateDecision` absent (a server of the previous release) reads as
 * undecided.
 */
export function awaitsLateDecision(document: {
  kind: DocumentKind;
  voted: boolean;
  late: boolean;
  finalVoteResult: VoteResult | null | undefined;
  lateDecision?: LateDocumentDecision | null;
}): boolean {
  return (
    document.late &&
    lateDecisionApplies(document) &&
    document.finalVoteResult == null &&
    (document.lateDecision ?? null) === null
  );
}
