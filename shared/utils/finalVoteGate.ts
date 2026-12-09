import type { AmendmentStatus } from "../constants/domain";

/**
 * What the final vote of a document does with each of its amendments (user's
 * decision of 2026-12-09), shared by the server's gate (recordFinalVote), the
 * control sheet and the session console:
 *
 * - `block` with `unpublished`: the Secretaría validated it and nobody else
 *   can read it, yet it still matters for the text: undecided, or approved
 *   (an acceptance by the main presenter under «incorporar las aceptadas»
 *   needs no publication when an office of the CEA presents the document).
 *   The Secretaría publishes it first: nobody decides an unpublished
 *   amendment (recordAmendmentOutcome refuses it), and publishing is all
 *   that unblocks an approved one.
 * - `block` with `undecided`: published and still undecided, late ones
 *   awaiting the assembly's admission and transactionals that can no longer
 *   go ahead included: the Mesa (or the assembly) settles it first.
 * - `lapse`: presented and never validated by the Secretaría, late or not:
 *   once the text is voted it loses its object, so it lapses («Decaída») in
 *   the vote's transaction, something the Mesa records anyway, rather than
 *   being declared inadmissible, which is the Secretaría's. A member's
 *   transactional still waiting for its main authors is `submitted`, so the
 *   code holds it presented, and lapses too; in practice none is left by
 *   then: its parents are published and undecided, which blocks the vote,
 *   and settling one closes it (transactionalClosure.ts). A draft, also a
 *   transactional saved and not presented, is not presented.
 * - null: nothing to do (see finalVoteAction for each status).
 *
 * The gate holds whatever the result of the vote: a rejection also closes
 * the document's amendments.
 */
export type FinalVoteBlockCause = "unpublished" | "undecided";

export type FinalVoteAction =
  | { kind: "block"; cause: FinalVoteBlockCause }
  | { kind: "lapse" };

/** What the gate reads of an amendment. */
export interface FinalVoteGateSubject {
  status: AmendmentStatus;
  validated: boolean;
  published: boolean;
}

export function finalVoteAction(
  row: FinalVoteGateSubject,
): FinalVoteAction | null {
  switch (row.status) {
    case "submitted":
      if (!row.validated) return { kind: "lapse" };
      return {
        kind: "block",
        cause: row.published ? "undecided" : "unpublished",
      };
    case "approved":
      // In the text: everyone must be able to read it first, so one the
      // Secretaría validated waits for its publication. Nothing approves an
      // amendment never validated (the Mesa decides only validated ones, and
      // the main presenter answers only what it can read validated), and
      // the Secretaría could not publish one anyway (publishAmendments
      // wants it validated): a row like that, from before validation
      // existed, stays in the text as it was rather than holding the vote
      // back for good.
      return row.validated && !row.published
        ? { kind: "block", cause: "unpublished" }
        : null;
    // Not presented: a draft, also one the Secretaría sent back for a
    // correction, is with its authors and stays as it is.
    case "draft":
      return null;
    // Never reaches the text, whoever settled it: rejected (by a vote or by
    // the main presenter's answer to a formal one), withdrawn, declared
    // inadmissible, lapsed, or replaced by a transactional (`transacted`:
    // the transactional is what reaches the text, and it is checked on
    // its own row).
    case "rejected":
    case "withdrawn":
    case "inadmissible":
    case "lapsed":
    case "transacted":
      return null;
  }
}

/** An amendment that holds the final vote back, and why. */
export interface FinalVoteBlocker {
  id: string;
  cause: FinalVoteBlockCause;
}

/**
 * The amendments that hold the final vote back and those it lapses, in the
 * order given.
 */
export function finalVoteGate(
  rows: readonly (FinalVoteGateSubject & { id: string })[],
): { blocking: FinalVoteBlocker[]; lapsing: string[] } {
  const blocking: FinalVoteBlocker[] = [];
  const lapsing: string[] = [];
  for (const row of rows) {
    const action = finalVoteAction(row);
    if (action?.kind === "block") {
      blocking.push({ id: row.id, cause: action.cause });
    } else if (action?.kind === "lapse") {
      lapsing.push(row.id);
    }
  }
  return { blocking, lapsing };
}

/**
 * The `reason` of the `amendment_lapsed` event the final vote records for
 * each amendment it lapses, with the vote's id (`voteId`): annulling that
 * vote brings back, to presented and pending validation, exactly those
 * still lapsed (finalVoteLapsesToRestore).
 */
export const FINAL_VOTE_LAPSE_REASON = "final_vote";

/**
 * The `reason` of the `amendment_reopened` event that annulling the final
 * vote records for each amendment it brings back.
 */
export const FINAL_VOTE_ANNULLED_REASON = "final_vote_annulled";

/**
 * Of the lapses a final vote recorded (`amendment_lapsed` events with
 * FINAL_VOTE_LAPSE_REASON and its `voteId`), the amendments its annulment
 * brings back: those still lapsed, once each. Nothing else changes an
 * amendment while the final vote stands (its amendments are closed), so
 * one no longer lapsed was changed by something else and stays.
 */
export function finalVoteLapsesToRestore(
  events: readonly { entityId: string; payload: Record<string, unknown> }[],
  voteId: string,
  statusOf: ReadonlyMap<string, AmendmentStatus>,
): string[] {
  const ids: string[] = [];
  for (const event of events) {
    if (
      event.payload.reason !== FINAL_VOTE_LAPSE_REASON ||
      event.payload.voteId !== voteId ||
      ids.includes(event.entityId) ||
      statusOf.get(event.entityId) !== "lapsed"
    ) {
      continue;
    }
    ids.push(event.entityId);
  }
  return ids;
}
