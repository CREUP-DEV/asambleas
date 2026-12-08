/**
 * Limits of the headcounts API (`shared/utils/schemas/headcount.ts`), apart
 * from its schemas so the client reads them without loading zod.
 */

/** Longest note on a headcount ("Inicio de la segunda jornada"). */
export const HEADCOUNT_NOTE_MAX_LENGTH = 300;
/** Most members a headcount lists; more is refused. */
export const HEADCOUNT_MAX_ENTRIES = 500;
