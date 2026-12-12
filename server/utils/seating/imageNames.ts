import type { LiveMessage } from "../domain/events";
import { parseSeatingImageFileName } from "./files";

/**
 * The image files a room's rows name now, per assembly, kept in this
 * process's memory for a short while (SAL-4). Sala asks for every logo at
 * once, and «Asistentes» for every photo: one by one, each cost the plan's
 * row and its own row (hundreds of queries in a second, during a vote if
 * that is when someone opens it). With these names a request costs only
 * what authenticates it (the user and the assembly) and the file's `stat`.
 *
 * Only a name found here is served from it. A name it lacks (an image that
 * has just arrived) is asked of the database as before, so nothing new is
 * refused; one that went is forgotten at the room's next live event
 * (`forgetOnSeatingMessage`, every `seating` change) or, should that be
 * missed (the hub lost its connection: its catch-up `poll` reaches the
 * streams only, never subscribeToAll), within SEATING_IMAGE_NAMES_TTL_MS.
 * The retention deletes the photo files themselves, so their `stat` fails
 * at once.
 */

/** How long a room's names are trusted without a live event. */
export const SEATING_IMAGE_NAMES_TTL_MS = 30_000;
/** Rooms kept at once; the oldest goes first. */
const MAX_ROOMS = 32;

export interface SeatingImageNames {
  planId: string;
  /** The names a request may be served from. */
  names: ReadonlySet<string>;
}

/** One image of a row: its kind, the row's id, version and file. */
export interface SeatingImageRow {
  kind: "logo" | "photo";
  id: string;
  version: string | null;
  file: string | null;
}

/**
 * The names served from the rows still in the room (`goneAt` null, the
 * caller's query): a file only while it is of the row's current version,
 * as GET .../seating/images/[file] asks, so an older file whose new
 * version is on its way is never served. No photo once the retention
 * stamped the plan.
 */
export function servedImageNames(
  rows: readonly SeatingImageRow[],
  photosRemoved: boolean,
): Set<string> {
  const names = new Set<string>();
  for (const row of rows) {
    if (!row.file || !row.version) continue;
    if (row.kind === "photo" && photosRemoved) continue;
    const parsed = parseSeatingImageFileName(row.file);
    if (
      parsed &&
      parsed.kind === row.kind &&
      parsed.id === row.id &&
      parsed.version === row.version
    ) {
      names.add(row.file);
    }
  }
  return names;
}

interface Entry {
  at: number;
  value: Promise<SeatingImageNames | null>;
}

const rooms = new Map<string, Entry>();

/**
 * The names of an assembly's room: kept ones while fresh, else `load`
 * (one load at a time per room, which every request then waits for). Null
 * when the assembly has no plan, or the load failed: the caller asks the
 * database then.
 */
export function seatingImageNames(
  assemblyId: string,
  load: () => Promise<SeatingImageNames | null>,
  now: number = Date.now(),
): Promise<SeatingImageNames | null> {
  const kept = rooms.get(assemblyId);
  if (kept && now - kept.at < SEATING_IMAGE_NAMES_TTL_MS) return kept.value;
  const value = load().catch(() => null);
  rooms.delete(assemblyId);
  rooms.set(assemblyId, { at: now, value });
  while (rooms.size > MAX_ROOMS) {
    const oldest = rooms.keys().next().value;
    if (oldest === undefined) break;
    rooms.delete(oldest);
  }
  // A failed or empty load is not kept: the next request tries again.
  void value.then((names) => {
    if (!names && rooms.get(assemblyId)?.value === value) {
      rooms.delete(assemblyId);
    }
  });
  return value;
}

/** Forgets a room's names (all of them without an id). */
export function forgetSeatingImageNames(assemblyId?: string): void {
  if (assemblyId === undefined) rooms.clear();
  else rooms.delete(assemblyId);
}

/**
 * A committed change of the room (any `seating` event: a sync, a person or
 * account gone, new images) forgets its names; the next request reads them
 * again. A `poll` forgets them all, should one ever come this way (today
 * the hub sends its catch-up `poll` to the streams only: the TTL covers it).
 */
export function forgetOnSeatingMessage(message: LiveMessage): void {
  if (message.type === "poll") forgetSeatingImageNames();
  else if (message.entityType === "seating") {
    forgetSeatingImageNames(message.assemblyId);
  }
}
