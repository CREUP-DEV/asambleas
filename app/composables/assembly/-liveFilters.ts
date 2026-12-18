/**
 * Which live events make the room refetch the AssemblyDto, the agenda, the
 * read marks and a DocumentDto. Pure, so it is unit-tested on its own
 * (-liveFilters.test.ts).
 *
 * Each filter lists what may change its DTO, read off the server's loader
 * and the events recorded next to its writes: a filter that misses one
 * leaves a stale screen until the next poll, and one that lets everything
 * through makes the whole room refetch on every vote.
 *
 * The leading dash keeps Nuxt from auto-importing this file
 * (`ignorePrefix`); import it explicitly.
 */
import type { LiveType } from "~~/shared/constants/activity";
import type { LiveEventDto } from "~~/shared/types/api";
import { PARTIAL_AMENDMENT_TYPES } from "~~/shared/utils/partialAmendments";

export { PARTIAL_AMENDMENT_TYPES };

type LiveEventLike = Pick<LiveEventDto, "type" | "entityType">;
type ScopedLiveEvent = Pick<
  LiveEventDto,
  "type" | "entityType" | "entityId" | "documentId"
>;

/**
 * Live events that change neither the AssemblyDto nor the agenda: the live
 * state (what the room is debating), the speaking turns, which the Mesa
 * changes all session long, the control sheet, whose notes reach no one
 * else, and the room (Sala), where every seat moved is an event. Section
 * pages that show them still receive every event through onLive.
 */
const IGNORED_LIVE_TYPES: ReadonlySet<LiveType> = new Set<LiveType>([
  "live_changed",
]);
const IGNORED_LIVE_ENTITIES: ReadonlySet<string> = new Set([
  "speakers",
  "control_sheet",
  "seating",
]);

/**
 * The amendment events that change which amendments a reader sees, or
 * whether a document has any (user's decision of 2026-11-20): the agenda's
 * counts (DocumentSummaryDto.amendmentCount, `hasAmendments`) and what is
 * left to read follow them. Admitting a late amendment publishes it, and
 * declaring a returned draft inadmissible makes it count as presented: both
 * come with a `decision` event, which no longer refetches the agenda, so
 * they are listed here. A withdrawn one put back in debate
 * (`amendment_reopened`) is seen again, so it counts too (user's decision of
 * 2026-11-20, reversing the morning's); reopenings are rare. Deciding one
 * (approved, rejected, lapsed, transacted), its presenter's answer, an
 * acceptance or a wording changes none of that, and every client
 * refetching the whole agenda for each of them is what slowed the session
 * down.
 */
export const AMENDMENT_LISTING_TYPES: ReadonlySet<string> = new Set([
  "amendment_created",
  "amendment_deleted",
  "amendment_submitted",
  "amendment_published",
  "amendment_validated",
  "amendment_validation_undone",
  "amendment_correction_requested",
  "amendment_withdrawn",
  "amendment_admitted",
  "amendment_inadmissible",
  "amendment_reopened",
]);

/**
 * The amendment events that may change a DocumentDto's `amendmentCount`
 * or `hasAmendments` (countVisibleAmendments, hasAnyAmendment): the listing
 * types and a change of who counts as one of its insiders, who see it
 * before it is public: its authors (`amendment_authors_changed`) and the
 * parties of a transactional (`transactional_source_dropped` takes some
 * away, `transactional_revision_applied` adds them).
 */
export const DOCUMENT_AMENDMENT_COUNT_TYPES: ReadonlySet<string> = new Set([
  ...AMENDMENT_LISTING_TYPES,
  "amendment_authors_changed",
  "transactional_source_dropped",
  "transactional_revision_applied",
]);

/**
 * What is left to read follows the same events as the agenda, plus a change
 * of an amendment's text or of who presents it (one's own never counts as
 * left to read).
 */
export const READ_MARK_AMENDMENT_TYPES: ReadonlySet<string> = new Set([
  ...AMENDMENT_LISTING_TYPES,
  "amendment_updated",
  "amendment_authors_changed",
]);

/**
 * Document events of the session itself, and of a text after its final
 * vote, that neither the AssemblyDto nor the read marks read
 * (loadAssemblyDto: published documents and the calendar; loadMarkable:
 * each document's base version and PDF):
 * - the assembly's decision on a late document (`lateDecision` of its
 *   summary only);
 * - the main presenter's answers opened to debate or published, and the
 *   Mesa's wording of a passage; `document_positions_debate_started` comes
 *   the first time each document goes into debate;
 * - a correction of form or a conciliation of a passage, proposed, made,
 *   rejected or withdrawn: they write `document_form_corrections` and,
 *   when made, a consolidated version, never the base;
 * - the acta de acuerdos written again from the votes (AGREEMENTS_RECORD_
 *   UPDATED), its corrections (`agreement_record_texts`), its «Regenerar»
 *   once approved (a consolidated version) and its signing
 *   (`agreement_record_signings`).
 * They would make every device fetch both again for nothing. An exclusion
 * list: a new document event keeps refetching until someone checks it. The
 * DocumentDto of that document follows them all (affectsDocumentDto), and
 * the agenda those that change a summary (AGENDA_UNCHANGED_DOCUMENT_TYPES
 * lists the others).
 */
export const SESSION_DOCUMENT_TYPES: ReadonlySet<string> = new Set([
  // The assembly treats a late document or not: only its summary's
  // `lateDecision` changes, which the agenda reads again.
  "document_late_treated",
  "document_late_not_treated",
  "document_positions_debate_started",
  "document_positions_published",
  "document_positions_unpublished",
  "passage_worded",
  "passage_wording_removed",
  "document_form_corrected",
  "document_form_correction_proposed",
  "document_form_correction_rejected",
  "document_form_correction_withdrawn",
  "passage_conciliated",
  "passage_conciliation_proposed",
  "agreements_record_corrected",
  "agreements_record_regenerated",
  "agreements_record_prepared",
  "agreements_record_signed",
  "agreements_record_signature_removed",
  "agreements_record_updated",
  "document_signing_prepared",
  "document_signed",
  "document_signature_removed",
  "document_signature_voided",
]);

/**
 * The acta de acuerdos written again from the votes, a quiet spell after
 * each item vote, election or final vote (regenerateAgreementsRecord). Not
 * approved yet, it gets a new base version, but its read mark leaves the
 * base out (documentRevision, user's decision of 2026-11-24), and the
 * AssemblyDto reads nothing of it, nor Directo's and the projection's
 * agenda any title: it is one of SESSION_DOCUMENT_TYPES. The agenda pages
 * still refetch it: the document's `updatedAt` moves, and it is the
 * optimistic lock of the forms opened from the summary.
 */
export const AGREEMENTS_RECORD_UPDATED = "agreements_record_updated";

/**
 * Document events that change no DocumentSummaryDto: they write neither
 * the document's row (its `updatedAt`, `consolidatedVersionId`) nor what
 * its summary counts. A correction of form or a conciliation proposed,
 * rejected or withdrawn, the acta's corrections and its signing. One made
 * (`document_form_corrected`, `passage_conciliated`) or the acta written
 * again does change it.
 */
export const AGENDA_UNCHANGED_DOCUMENT_TYPES: ReadonlySet<string> = new Set([
  "document_form_correction_proposed",
  "document_form_correction_rejected",
  "document_form_correction_withdrawn",
  "passage_conciliation_proposed",
  "agreements_record_corrected",
  "agreements_record_prepared",
  "agreements_record_signed",
  "agreements_record_signature_removed",
  "document_signing_prepared",
  "document_signed",
  "document_signature_removed",
  "document_signature_voided",
]);

/**
 * A document event that changes no title or listing of the agenda: those
 * SESSION_DOCUMENT_TYPES lists. Directo and the projection, which read the
 * agenda for its titles, skip them (live-view's affectsAgenda).
 */
export function keepsAgendaTitles(event: LiveEventLike): boolean {
  return (
    event.entityType === "document" && SESSION_DOCUMENT_TYPES.has(event.type)
  );
}

/** A document event whose summary in the agenda stays as it was. */
export function keepsAgendaSummary(event: LiveEventLike): boolean {
  return (
    event.entityType === "document" &&
    AGENDA_UNCHANGED_DOCUMENT_TYPES.has(event.type)
  );
}

/**
 * The Mesa's wording of a passage: the amendments list shows it, the
 * DocumentDto does not (it never touches the document's row).
 */
const PASSAGE_WORDING_TYPES: ReadonlySet<string> = new Set([
  "passage_worded",
  "passage_wording_removed",
]);

/** A document event that may change the AssemblyDto or the read marks. */
function isDocumentChange(event: LiveEventLike): boolean {
  return (
    event.entityType === "document" && !SESSION_DOCUMENT_TYPES.has(event.type)
  );
}

/** Whether a batch of live events may change what is left to read. */
export function shouldRefetchReadMarks(
  events: readonly LiveEventLike[],
): boolean {
  return events.some(
    (event) =>
      event.type === "poll" ||
      isDocumentChange(event) ||
      (event.entityType === "amendment" &&
        READ_MARK_AMENDMENT_TYPES.has(event.type)),
  );
}

/** Whether an event may change the assembly or its agenda. */
export function mayChangeAssemblyData(event: LiveEventLike): boolean {
  return (
    !IGNORED_LIVE_TYPES.has(event.type) &&
    !IGNORED_LIVE_ENTITIES.has(event.entityType)
  );
}

/** Live events that may change the AssemblyDto itself. */
function touchesAssembly(event: LiveEventLike): boolean {
  return (
    event.type === "poll" ||
    event.entityType === "assembly" ||
    // documentCount and nextMilestone depend on documents.
    isDocumentChange(event)
  );
}

/** Whether a batch of live events calls for refetching the AssemblyDto. */
export function shouldRefetchAssembly(
  events: readonly LiveEventLike[],
): boolean {
  return events.some(
    (event) => mayChangeAssemblyData(event) && touchesAssembly(event),
  );
}

/**
 * Entities whose events may change the agenda: the assembly (the calendar
 * that sets each document's window, the order of the items), its items and
 * its documents (each one's summary).
 */
export const AGENDA_ENTITY_TYPES: ReadonlySet<string> = new Set([
  "assembly",
  "agenda_item",
  "document",
]);

/**
 * Whether a batch of live events calls for refetching the agenda (items and
 * document summaries): a poll, the assembly, an agenda item or a document
 * but those that change no summary (AGENDA_UNCHANGED_DOCUMENT_TYPES), and
 * of the amendments only what changes which ones are seen
 * (AMENDMENT_LISTING_TYPES). An allow-list: votes, decisions, headcounts and
 * the projection's control change nothing in it («Se vota el punto» is the
 * item's own flag, not its vote), and they come with every vote.
 */
export function shouldRefetchAgenda(events: readonly LiveEventLike[]): boolean {
  return events.some(
    (event) =>
      event.type === "poll" ||
      (mayChangeAssemblyData(event) &&
        ((AGENDA_ENTITY_TYPES.has(event.entityType) &&
          !keepsAgendaSummary(event)) ||
          (event.entityType === "amendment" &&
            AMENDMENT_LISTING_TYPES.has(event.type)))),
  );
}

/** A decision whose `vote_recorded` the amendment's own event covers. */
const VOTED_AMENDMENT_TYPES: ReadonlySet<string> = new Set([
  "amendment_approved",
  "amendment_rejected",
]);

/**
 * The assembly event a document's amendments list reads: its status, since
 * a closed assembly takes every action away from its amendments but for an
 * Admin (AmendmentCapabilities, assemblyWritable), «deshacer validación»
 * from everyone (`can.unvalidate`, `assemblyClosed`), and the server then
 * refuses them with a 409. Nothing else of the assembly reaches that DTO: its calendar,
 * edits, agenda order and convocation do not (`late` is stored on the
 * amendment), so they never read the list again.
 */
const AMENDMENT_LIST_ASSEMBLY_TYPES: ReadonlySet<string> = new Set([
  "assembly_status_changed",
]);

/** An event of this document or of one of its amendments. */
function concernsDocument(event: ScopedLiveEvent, documentId: string): boolean {
  return (
    event.documentId === documentId ||
    (event.entityType === "document" && event.entityId === documentId)
  );
}

/** An assembly event that changes what its amendments allow. */
function changesAmendmentCapabilities(event: LiveEventLike): boolean {
  return (
    event.entityType === "assembly" &&
    AMENDMENT_LIST_ASSEMBLY_TYPES.has(event.type)
  );
}

/**
 * Whether a batch of live events may change this document's amendments
 * list (DocumentAmendmentsDto): a poll, any event of the document or of one
 * of its amendments, and the assembly's status
 * (AMENDMENT_LIST_ASSEMBLY_TYPES). The rule of the room's copies of that
 * list (amendmentsRefetchPlan narrows it to the amendments a batch changed)
 * and of Validación; the Mesa's console (touchesCurrent) and the control
 * sheet (affectsSheetAmendments) keep their own.
 */
export function affectsDocumentAmendments(
  events: readonly ScopedLiveEvent[],
  documentId: string | null | undefined,
): boolean {
  if (!documentId) return events.some((event) => event.type === "poll");
  return events.some(
    (event) =>
      event.type === "poll" ||
      concernsDocument(event, documentId) ||
      changesAmendmentCapabilities(event),
  );
}

/**
 * How a reader holding a document's amendments list (the room's: the
 * document page, Directo, the projection) follows a live batch: nothing,
 * the whole list, or only some amendments (GET .../amendments?ids=,
 * listDocumentAmendmentsByIds). Only what affectsDocumentAmendments lets
 * through counts. The whole list on a poll, on the assembly's status, on
 * any event of the document itself (its rule, its final vote, a passage
 * wording), on a relation, on an amendment event not in
 * PARTIAL_AMENDMENT_TYPES (those that change which amendments are seen, an
 * inclusion, a reclassification, a vote between alternatives, which records
 * a `decision_recorded`), on a `vote_recorded` with no decision of an
 * amendment beside it, and over `max` ids.
 */
export function amendmentsRefetchPlan(
  events: readonly ScopedLiveEvent[],
  documentId: string | null | undefined,
  max: number,
): { full: true } | { full: false; ids: string[] } | null {
  if (events.some((event) => event.type === "poll")) return { full: true };
  if (!documentId) return null;
  if (events.some(changesAmendmentCapabilities)) return { full: true };
  const own = events.filter((event) => concernsDocument(event, documentId));
  if (own.length === 0) return null;
  const voted = own.some(
    (event) =>
      event.entityType === "amendment" && VOTED_AMENDMENT_TYPES.has(event.type),
  );
  const ids = new Set<string>();
  for (const event of own) {
    if (
      event.entityType === "amendment" &&
      PARTIAL_AMENDMENT_TYPES.has(event.type)
    ) {
      ids.add(event.entityId);
    } else if (!(
      event.entityType === "vote" &&
      event.type === "vote_recorded" &&
      voted
    )) {
      return { full: true };
    }
  }
  if (ids.size === 0 || ids.size > max) return { full: true };
  return { full: false, ids: [...ids] };
}

/**
 * Whether a batch of live events may change the DocumentDto of this
 * document (loadDocumentDto), so the room refetches it only then, not on
 * every vote, answer or acceptance of one of its amendments:
 * - a poll (anything may have changed);
 * - an event of the document itself, but for the Mesa's wording of a
 *   passage (its row, versions, presenters, final vote, answers);
 * - one of its amendments appearing, going or changing who sees it
 *   (DOCUMENT_AMENDMENT_COUNT_TYPES: `amendmentCount`, `hasAmendments`);
 * - its final vote (`finalVoteId`): its unanimity changes as a `vote`
 *   event;
 * - the assembly (its status and calendar set the window and `can`).
 * The live state never changes it: putting the document on screen stamps
 * it projected without moving its `updatedAt` (stampProjected), so a form
 * open on it never turns stale on a `live_changed`, which carries no
 * `documentId`. Its amendments list follows every event of the document
 * instead (affectsDocumentAmendments).
 */
export function affectsDocumentDto(
  events: readonly ScopedLiveEvent[],
  documentId: string | null | undefined,
  finalVoteId?: string | null,
): boolean {
  return events.some((event) => {
    if (event.type === "poll") return true;
    if (!documentId) return false;
    switch (event.entityType) {
      case "document":
        return (
          event.entityId === documentId &&
          !PASSAGE_WORDING_TYPES.has(event.type)
        );
      case "amendment":
        return (
          event.documentId === documentId &&
          DOCUMENT_AMENDMENT_COUNT_TYPES.has(event.type)
        );
      case "vote":
        return Boolean(finalVoteId) && event.entityId === finalVoteId;
      case "assembly":
        return true;
      default:
        return false;
    }
  });
}

/**
 * What the acta de acuerdos page reads again (REC-8): what the server's
 * writer follows (server/plugins/agreements-record.ts, `RECORD_ENTITIES`:
 * the assembly, the agenda, a document, a vote, a decision), its own
 * writing included (`agreements_record_updated`, a `document` event), and
 * a poll. Never a speaking turn, a headcount, the live state, the control
 * sheet, the room or an amendment's own events, which change no agreement.
 */
const AGREEMENTS_RECORD_ENTITIES: ReadonlySet<string> = new Set([
  "assembly",
  "agenda_item",
  "document",
  "vote",
  "decision",
]);

/** Whether a live batch may change the acta de acuerdos page. */
export function affectsAgreementsRecord(
  events: readonly LiveEventLike[],
): boolean {
  return events.some(
    (event) =>
      event.type === "poll" || AGREEMENTS_RECORD_ENTITIES.has(event.entityType),
  );
}
