/**
 * Limits of the amendment API (`shared/utils/schemas/amendment.ts`), apart
 * from its schemas so the client reads them without loading zod.
 */

export const JUSTIFICATION_MAX_LENGTH = 20_000;
export const NOTE_MAX_LENGTH = 2_000;
/** The words a global replacement finds, and those it writes instead. */
export const GLOBAL_REPLACE_MAX_LENGTH = 500;
export const MAX_AUTHORS = 20;
export const MAX_TRANSACTIONAL_SOURCES = 20;
export const MAX_ADMISSION_BATCH = 500;

/** Approved amendments a passage holds, at most. */
export const MAX_PASSAGE_AMENDMENTS = 200;
