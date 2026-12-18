/**
 * Limits of the headcounts API (`shared/utils/schemas/headcount.ts`), apart
 * from its schemas so the client reads them without loading zod.
 */

/** Longest note on a headcount ("Inicio de la segunda jornada"). */
export const HEADCOUNT_NOTE_MAX_LENGTH = 300;
/** Most members a headcount lists; more is refused. */
export const HEADCOUNT_MAX_ENTRIES = 500;

/**
 * `GET .../headcounts?for=live`: the shape the live view reads (the room's:
 * the latest count whole, the earlier ones as figures, no roll call nor
 * invited accounts), for whoever asks, the Mesa included (HOJ-8).
 */
export const HEADCOUNTS_FOR_LIVE = "live";
