/**
 * Limits of stored document content (`shared/utils/schemas/content.ts`),
 * apart from its schemas so the client reads them without loading zod.
 */

export const BLOCK_TEXT_MAX_LENGTH = 20_000;
export const DOCUMENT_MAX_BLOCKS = 3_000;
/**
 * The most operations one amendment (or one wording of the Mesa) carries.
 * Its insertions, one or all together, may bring as many blocks as a
 * document holds (DOCUMENT_MAX_BLOCKS), since a new annex or a long table is
 * one insertion after one anchor (MOT-7).
 */
export const AMENDMENT_MAX_OPS = 2_000;
export const BLOCK_ID_PATTERN = /^[a-zA-Z0-9_-]{4,40}$/;

/** The longest description an image may carry. */
export const IMAGE_ALT_MAX_LENGTH = 500;
