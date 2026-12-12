/**
 * The event types the notices («Avisos», GET /api/me/notices) are made of,
 * shared by the server, which reads them (loadWorkNews in
 * server/utils/domain/news.ts), and the client, which reads the notices
 * again only on a live event of these types (liveEventsTouchNotices in
 * app/composables/shell/-notices.ts), so the two never drift.
 */

/** Events about the member's own amendments that count as news. */
export const NEWS_OUTCOME_TYPES = [
  "amendment_validated",
  "amendment_validation_undone",
  "amendment_published",
  "amendment_correction_requested",
  "amendment_reclassified",
  "amendment_authors_changed",
  "amendment_admitted",
  // Only when the extended deadline admitted it (`admitted`, isNewsEvent).
  "amendment_late_cleared",
  "amendment_inadmissible",
  "amendment_approved",
  "amendment_rejected",
  "amendment_withdrawn",
  "amendment_lapsed",
  "amendment_transacted",
  "amendment_reopened",
] as const;

/**
 * Events about an amendment to a document the member presents that count
 * as news for its presenters (isPresenterNews): the amendment new to them
 * (NEWS_ARRIVAL_TYPES) and closed by someone else.
 */
export const NEWS_PRESENTER_TYPES = [
  "amendment_validated",
  "amendment_published",
  "amendment_withdrawn",
  "amendment_lapsed",
  "amendment_transacted",
] as const;

/**
 * Events the Mesa's scope tells (mesaNewsKind, mesaCandidatesWhere): a
 * validation, an author's withdrawal, a party's answer to a transactional,
 * a transactional presented ready and an inclusion made ready.
 */
export const NEWS_MESA_TYPES = [
  "amendment_validated",
  "amendment_withdrawn",
  "acceptance_recorded",
  "amendment_submitted",
  "transactional_revision_ready",
] as const;

/**
 * Amendment events that may bring a notice to the authors of the amendment
 * (an answer, a party's answer to a transactional, what was settled about
 * it), or to the authors of the amendments a transactional groups.
 */
export const NOTICE_AUTHOR_EVENT_TYPES: readonly string[] = [
  "position_changed",
  "acceptance_recorded",
  ...NEWS_OUTCOME_TYPES,
];

/**
 * Amendment events that may bring a notice to the presenters of its
 * document, or end one: another presenter's answer, the amendment new to
 * them or closed, and its reopening, after which a closure no longer
 * stands (presenterClosureStands).
 */
export const NOTICE_PRESENTER_EVENT_TYPES: readonly string[] = [
  "position_changed",
  ...NEWS_PRESENTER_TYPES,
  "amendment_reopened",
];

/**
 * Amendment events on a document the member wrote an amendment to that may
 * add an amendment to the ones its notices come from: a transactional
 * presented (perhaps over the member's amendment), an inclusion applied to
 * one, and a change of authors (perhaps adding the member).
 */
export const NOTICE_WATCH_EVENT_TYPES: readonly string[] = [
  "amendment_submitted",
  "transactional_revision_applied",
  "amendment_authors_changed",
];

/**
 * Amendment events that may bring the Mesa a notice, or end one: its
 * scope's own (NEWS_MESA_TYPES), and a validation undone, a withdrawal
 * reopened and an inclusion applied or cancelled, after which such a
 * notice no longer stands (mesaNewsStands).
 */
export const NOTICE_MESA_EVENT_TYPES: readonly string[] = [
  ...NEWS_MESA_TYPES,
  "amendment_validation_undone",
  "amendment_reopened",
  "transactional_revision_applied",
  "transactional_revision_cancelled",
];
