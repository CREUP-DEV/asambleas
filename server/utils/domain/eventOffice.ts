import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import type { ActorOffice } from "~~/shared/types/api";

/**
 * Who acted as an office (SEG-6, user's decision of 2026-12-12): an event
 * only the staff records, done by an account of the Secretaría, the
 * Presidencia or the Mesa, says so («por la Secretaría») instead of naming
 * the cargo the account is linked to, which reads as a nameless «CEA» to
 * whoever may not see the cargos. The office goes into the payload when the
 * event is recorded (`as`, recordEvent); an older event takes it from the
 * current role of the account that recorded it (eventActorOffice).
 *
 * Never an act a member does as author or presenter (amendment_created,
 * amendment_submitted, an answer, a withdrawal by its author): «por la
 * Secretaría» there would say which cargo presented it.
 */

/**
 * The office an account acts as, by its role; null for any other role. An
 * Admin reads as the Secretaría (user's decision of 2026-12-12): what it
 * does on assemblies it does in the Secretaría's place.
 */
export function officeOfRole(
  roleName: string | null | undefined,
): ActorOffice | null {
  switch (roleName) {
    case SYSTEM_ROLES.ADMIN:
    case SYSTEM_ROLES.SECRETARIA:
      return "secretaria";
    case SYSTEM_ROLES.PRESIDENCIA:
      return "presidencia";
    case SYSTEM_ROLES.MODERADOR:
      return "mesa";
    default:
      return null;
  }
}

/** Events only the staff records, whatever the payload. */
const STAFF_EVENT_TYPES: ReadonlySet<string> = new Set([
  // Also the validation a transactional the Mesa composes gets with its
  // presentation (`method: "mesa"`): the Mesa presents it in the room, so
  // «por la Mesa» tells nothing new (user's decision of 2026-12-12).
  "amendment_validated",
  "amendment_published",
  "amendment_correction_requested",
  "amendment_validation_undone",
  "amendment_reclassified",
  "amendment_authors_changed",
  "amendment_admitted",
  "amendment_inadmissible",
  "amendment_late_cleared",
  "amendment_vote_without_effect",
  "vote_recorded",
  "vote_voided",
  "vote_unanimity_changed",
  "decision_recorded",
  "document_published",
  "document_status_changed",
  "document_late_treated",
  "document_late_not_treated",
  "document_correction_requested",
  "document_form_correction_rejected",
  "document_voted",
  "document_positions_published",
  "document_positions_unpublished",
  "document_positions_debate_started",
]);

/**
 * Whether only the staff records this event, so its actor acted as an
 * office. Some types are also recorded by members, told apart by the
 * payload:
 * - amendment_withdrawn, only by the Mesa (`by: "moderator"`), not by its
 *   author, a party's rejection or its sources closing;
 * - amendment_lapsed, except by its sources being transacted (a party's
 *   acceptance can do it);
 * - amendment_reopened, except by an answer of the presenter
 *   (`reason: "position_changed"`) or a source reopened (which an answer
 *   can do too);
 * - amendment_approved and amendment_rejected, except by the presenter's
 *   answer (`method: "proponent"`);
 * - document_form_corrected, when the Secretaría validated it
 *   (`validated: true`) or the Secretaría or the Mesa made it directly
 *   (`madeAs`), never one an authorized account or the presenter made;
 * - passage_conciliated, when the Secretaría or the Mesa made it.
 */
export function isStaffEvent(
  type: string,
  payload: Record<string, unknown> | null | undefined,
): boolean {
  if (STAFF_EVENT_TYPES.has(type)) return true;
  const data = payload ?? {};
  switch (type) {
    case "amendment_withdrawn":
      return data.by === "moderator";
    case "amendment_lapsed":
      return data.reason !== "sources_transacted";
    case "amendment_reopened":
      return (
        data.reason !== "position_changed" && data.reason !== "source_reopened"
      );
    case "amendment_approved":
    case "amendment_rejected":
      return data.method !== "proponent";
    case "document_form_corrected":
      return (
        data.validated === true ||
        data.madeAs === "secretaria" ||
        data.madeAs === "mesa"
      );
    case "passage_conciliated":
      return data.madeAs === "secretaria" || data.madeAs === "mesa";
    default:
      return false;
  }
}

/**
 * The office to record with an event (payload `as`): the acting account's,
 * when the event is a staff one; null otherwise. Reads the actor loosely:
 * some callers pass partial actors.
 */
export function recordedOffice(
  actor:
    | { user?: { role?: { name?: string | null } | null } }
    | null
    | undefined,
  type: string,
  payload: Record<string, unknown> | null | undefined,
): ActorOffice | null {
  if (!actor || !isStaffEvent(type, payload)) return null;
  return officeOfRole(actor.user?.role?.name);
}

function isOffice(value: unknown): value is ActorOffice {
  return value === "secretaria" || value === "presidencia" || value === "mesa";
}

/**
 * The office an event was done as (EventDto.actorOffice): the one recorded
 * with it, or, for an event recorded before it was (2026-12-12), the
 * current role of the account that did it. Null for an event that is not
 * a staff one, or done by an account of no office.
 */
export function eventActorOffice(
  type: string,
  payload: Record<string, unknown> | null | undefined,
  actorRole: string | null | undefined,
): ActorOffice | null {
  if (!isStaffEvent(type, payload)) return null;
  const recorded = payload?.as;
  if (isOffice(recorded)) return recorded;
  return officeOfRole(actorRole);
}
