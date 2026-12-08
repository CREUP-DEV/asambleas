/**
 * Limits of the vote inputs (`shared/utils/schemas/vote.ts`), apart from
 * its schemas so the client reads them without loading zod.
 */

export const VOTE_NOTE_MAX_LENGTH = 2_000;
export const VOTE_QUESTION_MAX_LENGTH = 500;
export const MAX_VOTE_COUNT = 100_000;

/** The most delegations a registered vote lists. */
export const MAX_VOTE_BALLOTS = 500;
