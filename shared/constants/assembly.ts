/**
 * Limits of the assembly, calendar, agenda and live session API
 * (`shared/utils/schemas/assembly.ts`), apart from its schemas so the
 * client reads them without loading zod.
 */

export const ASSEMBLY_LOCATION_MAX_LENGTH = 200;
export const CONVOCATION_INTRO_MAX_LENGTH = 20_000;
export const AGENDA_TITLE_MAX_LENGTH = 300;
export const AGENDA_DESCRIPTION_MAX_LENGTH = 5_000;
export const AGENDA_MAX_ITEMS = 500;
export const LIVE_MESSAGE_MAX_LENGTH = 500;
/** A speaking turn's limit: from 10 seconds to an hour. */
export const SPEAKING_LIMIT_MIN_SECONDS = 10;
export const SPEAKING_LIMIT_MAX_SECONDS = 3600;
/** The default limit of a speaking turn: three minutes (the column's default). */
export const DEFAULT_SPEAKING_LIMIT_SECONDS = 180;
export const MILESTONE_NOTE_MAX_LENGTH = 500;
/** The most amendments a bloc on screen holds (LiveStateBody.amendmentBloc). */
export const LIVE_BLOC_MAX_AMENDMENTS = 200;
export const ASSEMBLY_LIST_PAGE_SIZE = 20;

/** Points a stroke may carry in one piece, and events in one request. */
export const LIVE_POINTER_MAX_POINTS = 400;
export const LIVE_POINTER_MAX_EVENTS = 60;

/** How the room follows a secret vote's count (LiveTallyReveal). */
export const LIVE_TALLY_REVEALS = ["end", "live"] as const;

/**
 * A secret vote's count nobody has sent again for this long ends, on the
 * server and on the projection: the console repeats it every 15 s while
 * its form is open, and a hidden tab's timers fire once a minute, so 90 s
 * (as the projection control's CONTROL_TTL_MS) keeps a live count alive.
 */
export const LIVE_TALLY_TTL_MS = 90_000;
