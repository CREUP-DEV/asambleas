/**
 * Limits of the speaking turns API (`shared/utils/schemas/speakers.ts`),
 * apart from its schemas so the client reads them without loading zod.
 */

/** Longest name the Mesa can write for the person who asks to speak. */
export const SPEAKER_NAME_MAX_LENGTH = 120;
/** Waiting turns of one assembly; a longer queue is refused. */
export const SPEAKING_QUEUE_MAX_LENGTH = 200;
