import {
  PERMISSION_KEYS,
  readsControlSheet,
} from "~~/shared/constants/permissions";
import {
  moderates,
  notesSpeakers,
  recordsResults,
  reviewsAmendments,
  viewsSeating,
} from "~~/shared/utils/permissionRules";
import type { Actor } from "./actor";

/*
 * What an Actor may do, read from its permissions and its member alone: no
 * database, no request (ARQ-29). actor.ts re-exports every predicate, so a
 * module may import them from either; a pure module (visibility.ts) takes
 * them from here so that it does not load the database through actor.ts.
 */

/** Mesa de Moderación actions: live state, admissions, outcomes, votes. */
export function canModerate(actor: Actor): boolean {
  return moderates(actor.can);
}

export function canManageAssemblies(actor: Actor): boolean {
  return actor.can(PERMISSION_KEYS.ASSEMBLY_MANAGE);
}

export function canManageDocuments(actor: Actor): boolean {
  return actor.can(PERMISSION_KEYS.DOCUMENT_MANAGE);
}

/**
 * Reading the control sheet of an assembly (hoja de control): whoever may
 * edit it reads it too, and so do whoever notes the speakers and whoever
 * records results (assembly:vote_result), who do it from there
 * (CONTROL_SHEET_READER_KEYS, the one definition of its readers).
 */
export function canViewControlSheet(actor: Actor): boolean {
  return readsControlSheet(actor.can);
}

/**
 * Recording results (user's decision of 2026-11-19): votes and decisions
 * on amendments, documents' final votes and votes on agenda items, from the
 * console (the Mesa) or the control sheet. Besides the Mesa, whoever holds
 * assembly:vote_result, who records them from the sheet and never projects.
 */
export function canRecordResults(actor: Actor): boolean {
  return recordsResults(actor.can);
}

/**
 * Noting who spoke on an agenda item or an amendment (user's decision of
 * 2026-11-19), from the live view and the control sheet: the Mesa and
 * whoever holds session:record_speakers.
 */
export function canNoteSpeakers(actor: Actor): boolean {
  return notesSpeakers(actor.can);
}

/** Writing the control sheet: observations, the CEA position, its rows. */
export function canEditControlSheet(actor: Actor): boolean {
  return actor.can(PERMISSION_KEYS.CONTROL_SHEET_EDIT);
}

/**
 * Reading the room of an assembly (Sala): who sits where, with names and
 * photos. Whoever may edit it reads it too.
 */
export function canViewSeating(actor: Actor): boolean {
  return viewsSeating(actor.can);
}

/**
 * Correcting the form of an approved text directly (user's decision of
 * 2026-11-21; formCorrections.ts). The Secretaría and the Mesa hold it by
 * default; it can be granted to anyone on its own.
 */
export function canCorrectForm(actor: Actor): boolean {
  return actor.can(PERMISSION_KEYS.DOCUMENT_CORRECT_FORM);
}

/** Laying out the room and seating people. */
export function canEditSeating(actor: Actor): boolean {
  return actor.can(PERMISSION_KEYS.SEATING_EDIT);
}

/**
 * Admission review and amendment management (Secretaría):
 * amendment:review, or amendment:manage, which implies it
 * (PERMISSION_IMPLIED_BY).
 */
export function canReviewAmendments(actor: Actor): boolean {
  return reviewsAmendments(actor.can);
}

/** Whether the actor speaks for any of the given members. */
export function actsFor(
  actor: Actor,
  memberIds: (string | null | undefined)[],
): boolean {
  return Boolean(actor.memberId && memberIds.includes(actor.memberId));
}
