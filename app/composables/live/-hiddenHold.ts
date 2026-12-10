/**
 * The batches a hidden page holds (useAssemblyLive's holdWhileHidden): a
 * tab nobody looks at does not refetch on every change of the room, it
 * keeps what changed and refetches once when it is shown again. Desktop
 * browsers keep a hidden tab's stream open and its timers running, so
 * every hidden tab with the document, Directo or the agenda open used to
 * cost as much as one more device.
 *
 * What is held is kept deduplicated. A `poll` ("refetch everything")
 * absorbs everything else, and so does a hold grown past
 * LIVE_HELD_EVENTS_MAX: past that, one full refetch is cheaper than
 * following each change.
 *
 * The leading dash keeps Nuxt from auto-importing this file
 * (`ignorePrefix`); import it explicitly.
 */
import type { LiveEventDto } from "~~/shared/types/api";

/** Distinct changes held before they give way to a single `poll`. */
export const LIVE_HELD_EVENTS_MAX = 50;

/** The events once each, in the order they first came. */
export function dedupeLiveEvents(events: LiveEventDto[]): LiveEventDto[] {
  const seen = new Set<string>();
  return events.filter((event) => {
    const key = `${event.entityType}|${event.entityId}|${event.type}|${event.documentId ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * What a hidden page holds once `batch` joins `held`: both deduplicated,
 * or the single `poll` of the assembly when either holds one or they come
 * to more than LIVE_HELD_EVENTS_MAX distinct changes.
 */
export function holdLiveBatch(
  held: LiveEventDto[],
  batch: LiveEventDto[],
  poll: LiveEventDto,
): LiveEventDto[] {
  const all = [...held, ...batch];
  if (all.some((event) => event.type === "poll")) return [poll];
  const distinct = dedupeLiveEvents(all);
  return distinct.length > LIVE_HELD_EVENTS_MAX ? [poll] : distinct;
}
