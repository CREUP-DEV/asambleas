import type { DocumentSummaryDto } from "~~/shared/types/api";

/**
 * The result badge of a document (DOC-4): what lists, the agenda and the
 * document header show in place of «Texto final». «Approved pending»
 * covers both what keeps an approved text from being final, passages
 * pending conciliation and approved amendments it could not apply
 * (`pendingConciliation`); a rejection stores no text, so it never reads
 * as pending. Pure: components translate.
 */
export type FinalVoteBadge = "approved" | "approvedPending" | "rejected";

export function finalVoteBadge(
  document: Pick<DocumentSummaryDto, "finalVoteResult" | "pendingConciliation">,
): FinalVoteBadge | null {
  if (document.finalVoteResult === "rejected") return "rejected";
  if (document.finalVoteResult !== "approved") return null;
  return document.pendingConciliation > 0 ? "approvedPending" : "approved";
}
