import { eq } from "drizzle-orm";
import { db } from "../../db";
import { liveState } from "../../db/schema";
import { subscribeToAll } from "./hub";

/**
 * The document on screen of each assembly (`live_state.document_id`), as
 * the pointer of the Mesa needs it (POST .../live-pointer, SRV-9): its
 * batches arrive up to 25 times a second while the Mesa points or draws,
 * and each one read the row to drop the strokes on another document.
 *
 * Kept in this process's memory for LIVE_DOCUMENT_TTL_MS at most, and
 * forgotten at once when the hub hears any change of that assembly (a
 * `live_changed` among them), so a new document on screen takes its
 * pointer at once. The time limit stays for when the hub's LISTEN is down
 * (no `poll` reaches these listeners then, REC-10). A read that left
 * before such a change is never kept (the generation). The projection
 * drops a pointer of another document anyway, so at worst a stroke of the
 * previous document reaches the streams within that second.
 */
export const LIVE_DOCUMENT_TTL_MS = 1_000;

export interface LiveDocumentCache {
  /** The document on screen, or null (none, or no session). */
  get: (assemblyId: string) => Promise<string | null>;
  /** Forgets what it holds of the assembly (a change was heard). */
  forget: (assemblyId: string) => void;
}

/** Pure: the read and the clock are given, so the tests need no database. */
export function createLiveDocumentCache(options: {
  read: (assemblyId: string) => Promise<string | null>;
  now?: () => number;
  ttlMs?: number;
}): LiveDocumentCache {
  const now = options.now ?? Date.now;
  const ttl = options.ttlMs ?? LIVE_DOCUMENT_TTL_MS;
  const entries = new Map<string, { documentId: string | null; at: number }>();
  /** Bumped on each forget: a read that left before is not kept. */
  const generations = new Map<string, number>();
  /** One read at a time per assembly, shared by the batches that wait. */
  const inFlight = new Map<string, Promise<string | null>>();

  return {
    async get(assemblyId) {
      const entry = entries.get(assemblyId);
      if (entry && now() - entry.at < ttl) return entry.documentId;
      const running = inFlight.get(assemblyId);
      if (running) return running;
      const generation = generations.get(assemblyId) ?? 0;
      const read = options
        .read(assemblyId)
        .then((documentId) => {
          if ((generations.get(assemblyId) ?? 0) === generation) {
            entries.set(assemblyId, { documentId, at: now() });
          }
          return documentId;
        })
        .finally(() => {
          if (inFlight.get(assemblyId) === read) inFlight.delete(assemblyId);
        });
      inFlight.set(assemblyId, read);
      return read;
    },
    forget(assemblyId) {
      entries.delete(assemblyId);
      inFlight.delete(assemblyId);
      generations.set(assemblyId, (generations.get(assemblyId) ?? 0) + 1);
    },
  };
}

let shared: LiveDocumentCache | null = null;

/**
 * The document on screen of the assembly, through the process's cache
 * (createLiveDocumentCache), which listens to the hub from its first use.
 */
export function readLiveDocumentId(assemblyId: string): Promise<string | null> {
  if (!shared) {
    const cache = createLiveDocumentCache({
      read: async (id) => {
        const [state] = await db
          .select({ documentId: liveState.documentId })
          .from(liveState)
          .where(eq(liveState.assemblyId, id));
        return state?.documentId ?? null;
      },
    });
    subscribeToAll((message) => cache.forget(message.assemblyId));
    shared = cache;
  }
  return shared.get(assemblyId);
}
