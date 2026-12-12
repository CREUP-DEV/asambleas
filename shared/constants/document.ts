/**
 * Limits of the document API (`shared/utils/schemas/document.ts`), apart
 * from its schemas so the client reads them without loading zod.
 */

/** A document's title and summary (trimmed); an empty summary is null. */
export const DOCUMENT_TITLE_MAX_LENGTH = 300;
export const DOCUMENT_SUMMARY_MAX_LENGTH = 5_000;

/** More co-presenters than this is surely a mistake. */
export const MAX_CO_PROPONENTS = 20;

export const CORRECTION_NOTE_MAX_LENGTH = 2_000;

/** The note that goes with annulling a document's final vote. */
export const FINAL_VOTE_ANNUL_NOTE_MAX_LENGTH = 2_000;

/** The most a correction of form's reason or the Secretaría's note takes. */
export const FORM_CORRECTION_REASON_MAX_LENGTH = 2_000;
