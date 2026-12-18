import { sql } from "drizzle-orm";
import type { EventType } from "../../../shared/constants/activity";
import type { Executor } from "../../db/types";
import { cuid, events, notificationOutbox } from "../../db/schema";
import { eventMayNotify } from "../notifications/triggers";
import { liveAudienceOf } from "../live/audience";
import { notifyLive, type LiveMessage } from "../live/notify";
import type { Actor } from "./actor";
import { recordedOffice } from "./eventOffice";

/**
 * The database or an open transaction: what recordEvent and recordAudit
 * write through. Defined in server/db/types.ts (ARQ-30), re-exported here,
 * where most of the domain has always taken it.
 */
export type { Executor, Tx } from "../../db/types";

// The NOTIFY transport lives in live/notify.ts (ARQ-39); its names stay
// importable from here, where the domain has always taken them.
export {
  holdLiveNotices,
  LIVE_CHANNEL,
  liveNotice,
  notifyLive,
  sendLiveNotices,
  type LiveMessage,
} from "../live/notify";

export type EntityType =
  | "assembly"
  | "agenda_item"
  | "document"
  | "amendment"
  | "vote"
  | "decision"
  | "live"
  /** Speaking turns: entityId is the turn, or the assembly for visibility. */
  | "speakers"
  /** The Mesa's headcounts: entityId is the count. */
  | "headcount"
  /**
   * The control sheet: entityId is the sheet row (control_sheet_items or
   * control_sheet_amendments), the item or amendment in payload.subjectId.
   */
  | "control_sheet"
  /**
   * The room (Sala): entityId is the seating plan; the group, the person or
   * the counts in the payload, never a name.
   */
  | "seating"
  /**
   * Control of the projection passed to another session console
   * (projection_control_changed): entityId is the assembly. The Mesa's.
   */
  | "projection";

/**
 * Appends an event to the history and notifies live listeners. Inside a
 * transaction the notification is delivered on commit, so clients never see
 * a change that was rolled back; inside holdLiveNotices it waits for the
 * caller to send it with the rest (a bloc approved by assent). Notifications
 * carry ids only: clients refetch through the normal, permission-checked
 * endpoints.
 *
 * The time is the insert's own (`clock_timestamp()`), not the transaction's
 * start (`now()`, the column default): events recorded in one transaction
 * then keep the order the code records them in, cause before effect, since
 * histories sort by time and the random id only breaks exact ties.
 *
 * While an Admin acts as another account, the actor is that account and
 * `impersonation_id` names the impersonation (eventImpersonationId), so the
 * real Admin and the time window stay on record.
 *
 * An event that may send an email (eventMayNotify) also goes to
 * notification_outbox in the same transaction.
 *
 * An amendment event about what the room may not see (a draft, a
 * presented amendment not published) names its audience in the live
 * notice (liveAudienceOf, read here in the same transaction, after the
 * caller's own write), so the SSE streams of everyone else skip it
 * (liveMessageReaches); the email runner still hears every event.
 */
export async function recordEvent(
  executor: Executor,
  input: LiveMessage & {
    /**
     * A type of the catalogue (EVENT_TYPES in shared/constants/activity.ts),
     * so a new event cannot be recorded before it is declared there with
     * its payload keys (MAN-7). A live-only notice (LIVE_ONLY_TYPES) goes
     * through notifyLive, never here.
     */
    type: EventType;
    payload?: Record<string, unknown>;
    actor?: Actor | null;
    /**
     * The impersonation behind an event recorded with `actor: null` inside
     * an impersonated request (a transactional closed as a side effect, for
     * example). Defaults to the actor's.
     */
    impersonationId?: string | null;
  },
): Promise<void> {
  const id = cuid();
  // An event only the staff records keeps the office its actor acted as
  // (SEG-6): the history says «por la Secretaría», not the cargo.
  const office = recordedOffice(input.actor, input.type, input.payload);
  const payload = office
    ? { ...input.payload, as: office }
    : (input.payload ?? {});
  await executor.insert(events).values({
    id,
    assemblyId: input.assemblyId,
    entityType: input.entityType,
    entityId: input.entityId,
    type: input.type,
    payload,
    actorUserId: input.actor?.user.id ?? null,
    actorMemberId: input.actor?.memberId ?? null,
    impersonationId: eventImpersonationId(input),
    createdAt: sql`clock_timestamp()`,
  });
  // The email notifications read it once the change commits; a rollback
  // takes it away with the event (server/utils/notifications/*).
  if (eventMayNotify(input.type, input.payload)) {
    await executor.insert(notificationOutbox).values({ eventId: id });
  }

  const audience = await liveAudienceOf(executor, input);
  await notifyLive(executor, audience ? { ...input, audience } : input);
}

/**
 * The impersonation an event is recorded under: the explicit one when
 * given, otherwise the actor's, otherwise none.
 */
export function eventImpersonationId(input: {
  actor?: Pick<Actor, "impersonation"> | null;
  impersonationId?: string | null;
}): string | null {
  return input.impersonationId ?? input.actor?.impersonation?.id ?? null;
}
