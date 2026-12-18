import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import { logWarn } from "../core/logger";
import type { LiveType } from "../../../shared/constants/activity";
import type { Executor } from "../../db/types";
import type { EntityType } from "../domain/events";
import type { LiveAudience } from "./audience";

/**
 * The live transport's sending half (ARQ-39): the Postgres NOTIFY channel and
 * the notices written to it. hub.ts is the receiving half. domain/ reaches it
 * through recordEvent (domain/events.ts), which re-exports these names, or by
 * importing them from here; nothing here reads the domain.
 */

export const LIVE_CHANNEL = "assembly_events";

export interface LiveMessage {
  assemblyId: string;
  entityType: EntityType;
  entityId: string;
  /**
   * An event of the catalogue (EVENT_TYPES) or a live-only notice
   * (LIVE_ONLY_TYPES: `poll`, `seating_images_ready`), so a misspelt or
   * undeclared type does not compile (MAN-7).
   */
  type: LiveType;
  /** Present for document-scoped changes, so clients refresh only what changed. */
  documentId?: string;
  /**
   * Who the SSE streams tell, when not everyone sees the amendment it is
   * about (server/utils/live/audience.ts); absent means everyone. Set by
   * recordEvent, never sent to clients (toLiveEventDto).
   */
  audience?: LiveAudience;
}

/** The NOTIFY payload limit is 8000 bytes; an audience never risks it. */
const MAX_NOTICE_BYTES = 7_500;

/**
 * Tells live listeners that something changed, without a history row: for
 * what is not a change anyone made, such as a cached image of the seating
 * view arriving (server/utils/seating/images.ts). Ids only, like every live
 * message. recordEvent calls it for every event.
 */
export async function notifyLive(
  executor: Executor,
  input: LiveMessage,
): Promise<void> {
  const message = liveNotice(input);
  const held = heldNotices.getStore();
  if (held) {
    held.push(message);
    return;
  }
  await executor.execute(
    sql`select pg_notify(${LIVE_CHANNEL}, ${JSON.stringify(message)})`,
  );
}

/**
 * The live notice of `input`: its ids and, when it has one, its audience,
 * left out (everyone is told) should it make the notice too long.
 */
export function liveNotice(input: LiveMessage): LiveMessage {
  const message: LiveMessage = {
    assemblyId: input.assemblyId,
    entityType: input.entityType,
    entityId: input.entityId,
    type: input.type,
    ...(input.documentId ? { documentId: input.documentId } : {}),
  };
  if (!input.audience) return message;
  const withAudience = { ...message, audience: input.audience };
  return JSON.stringify(withAudience).length > MAX_NOTICE_BYTES
    ? message
    : withAudience;
}

/** The live notices held back by the holdLiveNotices around this call. */
const heldNotices = new AsyncLocalStorage<LiveMessage[]>();

/**
 * Runs `run` holding back the live notices of what it records: notifyLive
 * (and so recordEvent, also in the helpers it calls) puts each message in
 * `held` instead of notifying, while the history row and the outbox entry
 * are written in their transaction as usual. The caller sends them with
 * sendLiveNotices once its work is over, so a request that commits several
 * changes one after another (a bloc approved by assent, several amendments
 * lapsed) reaches the room as one batch instead of one refetch per change:
 * with commits 50-100 ms apart, the clients' debounce kept restarting and
 * the room refetched in the middle of the bloc. The scope follows the async
 * calls of `run` only, never another request; nothing on the outcome path
 * notifies from work left running after `run` (a timer, an unawaited
 * promise), which would land in a list already sent.
 */
export function holdLiveNotices<T>(
  held: LiveMessage[],
  run: () => Promise<T>,
): Promise<T> {
  return heldNotices.run(held, run);
}

/**
 * Sends held live notices (holdLiveNotices) in one statement, so they reach
 * the listeners together; a repeated one goes once. Should that statement
 * fail, they go one by one, as notifyLive sends them. Call it after the
 * changes they announce have committed, never inside their transaction.
 */
export async function sendLiveNotices(
  executor: Executor,
  messages: readonly LiveMessage[],
): Promise<void> {
  const payloads = [
    ...new Set(messages.map((message) => JSON.stringify(message))),
  ];
  if (payloads.length === 0) return;
  try {
    // json_array_elements_text names its column `value`.
    await executor.execute(
      sql`select pg_notify(${LIVE_CHANNEL}, value) from json_array_elements_text(${JSON.stringify(payloads)}::json)`,
    );
  } catch (error) {
    logWarn("events.sendLiveNotices", {
      reason: "batch failed, sending one by one",
      error: String(error),
    });
    for (const payload of payloads) {
      await executor.execute(
        sql`select pg_notify(${LIVE_CHANNEL}, ${payload})`,
      );
    }
  }
}
