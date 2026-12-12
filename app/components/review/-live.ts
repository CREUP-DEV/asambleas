/**
 * Which live events can change the Secretaría's validation inbox, so the
 * hub's badge and the inbox refetch only when it matters. No Nuxt or Vue
 * APIs here, so it is unit-tested on its own (-live.test.ts).
 *
 * The leading dash keeps Nuxt from registering this file as a component
 * (`ignorePrefix`); import it explicitly.
 */
import type { EventType } from "~~/shared/constants/activity";

/**
 * What the lists below may name: a type of the event catalogue, or "poll"
 * (the stream's synthetic refetch), so a misspelt type does not compile
 * (MAN-7). The sets stay `ReadonlySet<string>` for the events they test.
 */
type LiveType = EventType | "poll";

/**
 * Live event types that can change the inbox: documents and amendments
 * entering or leaving it, or changing what a card shows (title, admission).
 * An acceptance counts: the main authors accepting a transactional is what
 * makes it ready for validation, and one of them rejecting it closes it.
 * So does an amendment being transacted: a transactional that replaces it
 * takes it out of the inbox. Outcomes count too: a transactional still
 * waiting is closed when any amendment it groups is decided, withdrawn,
 * lapsed, incorporated or replaced, and nothing is validated after the
 * document's final vote (annulling it opens the document again). "poll" is
 * the synthetic event sent while the live stream is down, when anything
 * may have changed. Vote tallies, positions and draft edits are left out:
 * they never touch what waits for validation. So is `amendment_created`:
 * a draft never waits for validation, and a transactional presented at
 * once sends `amendment_submitted` too (VAL-3).
 *
 * The outcomes (REVIEW_OUTCOME_TYPES) come with every vote of the session,
 * so they count only for the amendments the list holds (affectsReviewQueue
 * with `watched`).
 */
export const REVIEW_LIVE_TYPES: ReadonlySet<string> = new Set<string>([
  "poll",
  "document_created",
  "document_updated",
  "document_submitted",
  "document_correction_requested",
  "document_published",
  "document_status_changed",
  "document_deleted",
  "amendment_submitted",
  "amendment_validated",
  "amendment_validation_undone",
  "amendment_published",
  "amendment_correction_requested",
  // The inbox shows the kind of each amendment.
  "amendment_reclassified",
  // And who presents it.
  "amendment_authors_changed",
  "amendment_withdrawn",
  // The Mesa can declare lapsed a late one still waiting for the assembly.
  "amendment_lapsed",
  "amendment_deleted",
  "amendment_reopened",
  "amendment_admitted",
  "amendment_inadmissible",
  // An extended deadline puts late ones back on time (ENM-10).
  "amendment_late_cleared",
  "amendment_transacted",
  // Deciding an amendment closes the transactionals still waiting over it.
  "amendment_approved",
  "amendment_rejected",
  "acceptance_recorded",
  "document_voted",
  "final_vote_annulled",
  // Corrections of form proposed to an approved text.
  "document_form_corrected",
  "document_form_correction_proposed",
  "document_form_correction_rejected",
  "document_form_correction_withdrawn",
  // Conciliations of a passage left pending by the final vote.
  "passage_conciliated",
  "passage_conciliation_proposed",
] satisfies LiveType[]);

/**
 * The outcomes among REVIEW_LIVE_TYPES: they come with every vote,
 * assent or withdrawal of the session, and change the inbox only through
 * an amendment it holds, one a transactional it holds groups, or a
 * transactional over one it holds (closing it sends `amendment_withdrawn`
 * for the transactional itself). `amendment_reopened` is not one: a reopened
 * amendment may come back to the inbox without being in it.
 */
export const REVIEW_OUTCOME_TYPES: ReadonlySet<string> = new Set<string>([
  "amendment_approved",
  "amendment_rejected",
  "amendment_lapsed",
  "amendment_transacted",
  "amendment_withdrawn",
] satisfies LiveType[]);

/**
 * The amendment ids whose outcome changes a list of the inbox: each one
 * listed, what a listed transactional groups and the transactionals over a
 * listed one. Null while the list is not loaded: then every outcome counts.
 */
export function reviewWatchedIds(
  rows:
    | readonly {
        amendment: {
          id: string;
          sourceIds: readonly string[];
          transactionalIds: readonly string[];
        };
      }[]
    | null
    | undefined,
): ReadonlySet<string> | null {
  if (!rows) return null;
  const ids = new Set<string>();
  for (const { amendment } of rows) {
    ids.add(amendment.id);
    for (const id of amendment.sourceIds) ids.add(id);
    for (const id of amendment.transactionalIds) ids.add(id);
  }
  return ids;
}

/**
 * The `watched` ids for affectsReviewQueue as the queue's read stands: null
 * while a read is on its way (`status` "pending"), since the queue it brings
 * is not known yet and may have left before the outcome, so every outcome
 * counts and replaces it (VAL-3); else reviewWatchedIds of the rows held.
 */
export function reviewWatchedIdsWhile(
  status: string,
  rows: Parameters<typeof reviewWatchedIds>[0],
): ReadonlySet<string> | null {
  return status === "pending" ? null : reviewWatchedIds(rows);
}

/**
 * Whether a batch of live events may have changed the review queue. An
 * outcome counts only for an id in `watched` (reviewWatchedIds of the
 * queue's amendments), so a vote on an amendment the queue does not hold
 * reads nothing, and an empty queue, or one without amendments for whoever
 * only validates documents, reads nothing on any vote (VAL-3); without
 * `watched` (null) every outcome counts. Every other type of
 * REVIEW_LIVE_TYPES always counts: submissions, admissions, validations,
 * publications, reopenings, acceptances, the document's types and `poll`.
 */
export function affectsReviewQueue(
  events: readonly { type: string; entityId?: string }[],
  watched: ReadonlySet<string> | null = null,
): boolean {
  return events.some(
    (event) =>
      REVIEW_LIVE_TYPES.has(event.type) &&
      (watched === null ||
        !REVIEW_OUTCOME_TYPES.has(event.type) ||
        (event.entityId !== undefined && watched.has(event.entityId))),
  );
}

/** Outcomes that only take an amendment out of «Publicadas». */
const VALIDATED_DROP_TYPES: ReadonlySet<string> = new Set([
  "amendment_approved",
  "amendment_rejected",
  "amendment_transacted",
]);

/**
 * What «Publicadas» (ValidatedList) does with a live batch (VAL-4):
 * - "none": nothing of it can change the list;
 * - `{ drop }`: only amendments it lists were decided or replaced, which
 *   only takes them out: they leave in place, with no read (deciding one
 *   that a transactional groups closes the transactional, whose own
 *   `amendment_withdrawn` reads the list again);
 * - "reload": anything else that may change it, read again. A withdrawal
 *   or a lapse always is one: a transactional closed sets free the
 *   amendments it grouped, which the list leaves out while grouped.
 * Decisions on amendments it does not list change nothing. `rows` null
 * (not read yet) reloads on any type of REVIEW_LIVE_TYPES, and so does a
 * batch that comes while a read is on its way (`reading`): that read may
 * have left before the decision, and the ids it will bring are not known
 * yet, so even a decision of an id not listed now reads again.
 */
export function validatedListLivePlan(
  events: readonly { type: string; entityId?: string }[],
  rows: readonly { amendment: { id: string } }[] | null,
  reading = false,
): "none" | "reload" | { drop: string[] } {
  const relevant = events.filter((event) => REVIEW_LIVE_TYPES.has(event.type));
  if (relevant.length === 0) return "none";
  if (rows === null || reading) return "reload";
  if (!relevant.every((event) => VALIDATED_DROP_TYPES.has(event.type))) {
    return "reload";
  }
  const listed = new Set(rows.map((row) => row.amendment.id));
  const drop = [
    ...new Set(
      relevant
        .map((event) => event.entityId)
        .filter((id): id is string => id !== undefined && listed.has(id)),
    ),
  ];
  return drop.length > 0 ? { drop } : "none";
}

/**
 * Whether a write of the inbox, already patched into the queue, refetches
 * it at once. A read on its way (`status` "pending") may have left before
 * the write and would bring the old queue back when it lands (a card just
 * validated pending again, whose «Validar» answers 409): it is replaced.
 * Otherwise the write's own live event refetches the queue, in the run the
 * hub's badge shares (liveRefresh), so the write sends no request of its
 * own: refetching here too would be aborted by that run, one read wasted
 * per action. Without the live stream (`connected` false) no event may
 * come, and it refetches now.
 */
export function refetchesAfterWrite(state: {
  status: string;
  connected: boolean;
}): boolean {
  return state.status === "pending" || !state.connected;
}
