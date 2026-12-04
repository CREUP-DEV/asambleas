/**
 * The `?ids=` of GET .../documents/[document]/amendments, which reads some
 * amendments of the list instead of all of it (PartialDocumentAmendmentsDto).
 * Shared so the client never asks for more than the server answers.
 */

/**
 * The amendment events whose change stays within that amendment and the
 * ones whose DTO reads it (the amendments a transactional groups, the
 * transactionals over one), each of the others it changes coming with its
 * own event in the same batch: a decision (the vote's `vote_recorded`
 * comes with it), what an approved transactional replaces
 * (`amendment_transacted`) and what it lapses (`amendment_lapsed`), an
 * answer and a party's acceptance. None of them changes who sees what. A
 * transactional the decision closes comes as `amendment_withdrawn`, a
 * listing type. An allow-list: a type not checked here reads the whole
 * list. The server pushes those amendments to the streams that follow
 * `amendments` (server/utils/live/amendmentsPush.ts), so the room's copies
 * read them without a request (app/composables/live/-amendmentPushes.ts).
 */
export const PARTIAL_AMENDMENT_TYPES: ReadonlySet<string> = new Set([
  "amendment_approved",
  "amendment_rejected",
  "amendment_lapsed",
  "amendment_transacted",
  "position_changed",
  "acceptance_recorded",
]);

/** At most this many ids per request; a reader with more reads the list. */
export const PARTIAL_AMENDMENTS_MAX = 20;

/** An amendment id (cuid) or anything close: no separators, no spaces. */
const AMENDMENT_ID = /^[\w-]{1,64}$/;

/**
 * The ids of `?ids=a,b` (a repeated `ids` counts too), trimmed and without
 * repeats: undefined when the parameter is absent (the whole list), null
 * when it is malformed, empty or names more than PARTIAL_AMENDMENTS_MAX.
 */
export function parseAmendmentIdsQuery(
  value: unknown,
): string[] | null | undefined {
  if (value === undefined) return undefined;
  const parts = Array.isArray(value) ? value : [value];
  if (!parts.every((part) => typeof part === "string")) return null;
  const ids = [
    ...new Set(
      (parts as string[])
        .flatMap((part) => part.split(","))
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    ),
  ];
  if (ids.length === 0 || ids.length > PARTIAL_AMENDMENTS_MAX) return null;
  return ids.every((id) => AMENDMENT_ID.test(id)) ? ids : null;
}
