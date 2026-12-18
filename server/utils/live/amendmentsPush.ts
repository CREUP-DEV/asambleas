import { eq } from "drizzle-orm";
import type { LiveAmendmentsPushDto } from "~~/shared/types/api";
import {
  PARTIAL_AMENDMENTS_MAX,
  PARTIAL_AMENDMENT_TYPES,
} from "~~/shared/utils/partialAmendments";
import { db } from "../../db";
import { assemblies, documents } from "../../db/schema";
import { logError, logWarn } from "../core/logger";
import type { Actor } from "../domain/actor";
import {
  buildDocumentAmendmentContext,
  loadAmendmentsByIds,
  projectAmendmentsByIds,
  type AmendmentsByIdsData,
} from "../domain/amendments";
import { loadMilestones } from "../domain/documents";
import type { LiveMessage } from "../domain/events";
import { loadAnswersOnValidation } from "../domain/executiveMembers";
import { loadCoProponentIds } from "../domain/presenters";
import { canSeeDocument } from "../domain/visibility";
import { liveMessageReaches } from "./audienceFilter";
import { subscribeToAssembly } from "./hub";
import { coalescedLoader } from "./statePush";

/**
 * The amendments a committed change touched, pushed to the streams that
 * ask for them (`?channels=amendments`, GET .../live) instead of every
 * device of the room reading them (GET .../amendments?ids=) after each
 * vote, answer or acceptance: some 80 requests per vote, each paying the
 * session, the assembly, the document and a dozen queries.
 *
 * The DTOs are per reader (what each may do, the offices it may not see,
 * the answers it may read), so the push is not one copy for everyone as
 * the live state is (./statePush.ts): what they read of the database,
 * the same for every reader, is loaded once per change
 * (loadAmendmentsByIds), and each stream gets its own reader's answer,
 * projected without a query (projectAmendmentsByIds), the very function
 * the GET answers with. Each stream is answered only for the ids of the
 * events it was told of (liveMessageReaches), and for the actor it opened
 * with: a role that changes applies once it reconnects, as for the
 * events themselves.
 *
 * Loads go one at a time per document (coalescedLoader): an event that
 * comes while one loads makes it load again, with every id asked so far,
 * and only that load is delivered, so a push always read the database
 * after every event it answers. A failed load delivers nothing: clients
 * read the amendments themselves when no push comes.
 *
 * Each stream's answer is projected and serialized apart, so a push to a
 * full room is answered PUSH_BATCH streams at a time, letting the process
 * serve other requests between them (the next load of the document waits
 * until the push ends, so a stream never gets an older answer after a
 * newer one). An event for one of its ids that comes while the push waits
 * stops it: the streams not yet answered were told of that event before
 * the answer, which predates it, and would take it for the newer one
 * (app/composables/live/-amendmentPushes.ts), so its ids are asked again
 * and the next load answers them. A push that kept the process busy over
 * SLOW_PUSH_MS is logged with its streams and bytes, to tell whether it
 * weighs. Not
 * memoized per reader: what a reader may read depends on its whole actor,
 * and a fingerprint that missed something would hand one reader another's
 * answers.
 */

/** Streams answered before a push lets the process do something else. */
export const PUSH_BATCH = 25;
/** A push that kept the process busy longer than this is logged. */
export const SLOW_PUSH_MS = 100;

/** Whether a committed event asks for a push (PARTIAL_AMENDMENT_TYPES). */
export function isAmendmentPushEvent(
  message: Pick<LiveMessage, "entityType" | "type" | "documentId">,
): boolean {
  return (
    message.entityType === "amendment" &&
    PARTIAL_AMENDMENT_TYPES.has(message.type) &&
    typeof message.documentId === "string"
  );
}

/**
 * What a stream does with its answer: sends it, and may return how many
 * bytes it sent (a number, for the slow push's log).
 */
export type AmendmentPushDeliver = (push: LiveAmendmentsPushDto) => unknown;

/** One stream that follows `amendments`. */
interface PushListener {
  actor: Actor;
  deliver: AmendmentPushDeliver;
}

/** The asked ids of each `${assemblyId}|${documentId}`, with their events. */
type AskedIds = Map<string, LiveMessage[]>;

/** What one load read, for every stream of the assembly. */
interface LoadedPush {
  /** The ids it answers (cleared from those asked once delivered). */
  asked: AskedIds;
  /** Null when the load failed or the document is gone. */
  read: {
    documentId: string;
    forActor: (actor: Actor) => LiveAmendmentsPushDto | null;
  } | null;
}

const listeners = new Map<string, Set<PushListener>>();
const hubSubscriptions = new Map<string, () => void>();
const askedByKey = new Map<string, AskedIds>();

function pushKey(assemblyId: string, documentId: string): string {
  return `${assemblyId}|${documentId}`;
}

/**
 * The answer of each reader to a push of `asked` ids, from one read of the
 * database: null for a reader that may not see the document, was told of
 * none of them, or of more than PARTIAL_AMENDMENTS_MAX (a bloc), since its
 * page then reads the whole list anyway (amendmentsRefetchPlan).
 */
export function projectAmendmentsPush(input: {
  assembly: Parameters<typeof buildDocumentAmendmentContext>[1];
  document: Parameters<typeof buildDocumentAmendmentContext>[2];
  milestones: Parameters<typeof buildDocumentAmendmentContext>[3];
  presenterSeesValidated: boolean;
  data: AmendmentsByIdsData;
  asked: AskedIds;
  actor: Actor;
}): LiveAmendmentsPushDto | null {
  const { actor, document } = input;
  if (!canSeeDocument(actor, document)) return null;
  const ids = [...input.asked]
    .filter(([, messages]) =>
      messages.some((message) => liveMessageReaches(actor, message)),
    )
    .map(([id]) => id);
  if (ids.length === 0 || ids.length > PARTIAL_AMENDMENTS_MAX) return null;
  const ctx = buildDocumentAmendmentContext(
    actor,
    input.assembly,
    document,
    input.milestones,
    input.presenterSeesValidated,
  );
  return {
    documentId: document.id,
    ids,
    ...projectAmendmentsByIds(ctx, input.data, ids),
  };
}

async function loadPush(key: string): Promise<LoadedPush> {
  const asked: AskedIds = new Map(
    [...(askedByKey.get(key) ?? [])].map(([id, messages]) => [
      id,
      [...messages],
    ]),
  );
  const [assemblyId, documentId] = key.split("|") as [string, string];
  // Over the limit for every stream: no page would take it.
  if (
    asked.size > PARTIAL_AMENDMENTS_MAX &&
    [...asked.values()].every((messages) =>
      messages.some((message) => !message.audience),
    )
  ) {
    return { asked, read: null };
  }
  try {
    const assembly = await db.query.assemblies.findFirst({
      where: eq(assemblies.id, assemblyId),
    });
    const row = await db.query.documents.findFirst({
      where: eq(documents.id, documentId),
    });
    if (!assembly || !row || row.assemblyId !== assemblyId) {
      return { asked, read: null };
    }
    const document = {
      ...row,
      coProponentMemberIds:
        (await loadCoProponentIds(db, [row.id])).get(row.id) ?? [],
    };
    const milestones = await loadMilestones(db, assemblyId);
    const presenterSeesValidated = await loadAnswersOnValidation(db, document);
    // Every reader's: who recorded the answers, and the offices a masked
    // reader's answers hide.
    const data = await loadAmendmentsByIds(documentId, [...asked.keys()], {
      positions: true,
      executiveIds: true,
    });
    return {
      asked,
      read: {
        documentId,
        forActor: (actor) =>
          projectAmendmentsPush({
            assembly,
            document,
            milestones,
            presenterSeesValidated,
            data,
            asked,
            actor,
          }),
      },
    };
  } catch (error) {
    logError("live.amendments", error, { assemblyId, documentId });
    return { asked, read: null };
  }
}

/** Lets the event loop run what waits (I/O, timers) before going on. */
function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Whether an event for one of the push's ids came since it was loaded. */
function askedAgain(key: string, loaded: LoadedPush): boolean {
  const pending = askedByKey.get(key);
  if (!pending) return false;
  for (const id of loaded.asked.keys()) if (pending.has(id)) return true;
  return false;
}

/** Asks the push's ids again, with their events, for the next load. */
function askAgain(key: string, loaded: LoadedPush): void {
  let pending = askedByKey.get(key);
  if (!pending) {
    pending = new Map();
    askedByKey.set(key, pending);
  }
  for (const [id, messages] of loaded.asked) {
    pending.set(id, [...messages, ...(pending.get(id) ?? [])]);
  }
}

async function deliverPush(key: string, loaded: LoadedPush): Promise<void> {
  const pending = askedByKey.get(key);
  if (pending) {
    for (const id of loaded.asked.keys()) pending.delete(id);
    if (pending.size === 0) askedByKey.delete(key);
  }
  const read = loaded.read;
  if (!read) return;
  const [assemblyId] = key.split("|") as [string];
  const streams = [...(listeners.get(assemblyId) ?? [])];
  let busyMs = 0;
  let sliceStart = performance.now();
  let answered = 0;
  let bytes = 0;
  for (const [index, listener] of streams.entries()) {
    if (index > 0 && index % PUSH_BATCH === 0) {
      busyMs += performance.now() - sliceStart;
      await yieldToLoop();
      sliceStart = performance.now();
      // The streams left were told of a newer event for one of its ids
      // before this answer: the next load (the event asked for it) answers
      // them, with every id of this push.
      if (askedAgain(key, loaded)) {
        askAgain(key, loaded);
        break;
      }
    }
    // A stream closed while the push waited.
    if (!listeners.get(assemblyId)?.has(listener)) continue;
    let push: LiveAmendmentsPushDto | null;
    try {
      push = read.forActor(listener.actor);
    } catch (error) {
      logError("live.amendments", error, {
        assemblyId,
        documentId: read.documentId,
      });
      continue;
    }
    if (!push) continue;
    answered += 1;
    const sent = listener.deliver(push);
    if (typeof sent === "number") bytes += sent;
  }
  busyMs += performance.now() - sliceStart;
  if (busyMs > SLOW_PUSH_MS) {
    logWarn("live.amendments", {
      outcome: "slow_push",
      assemblyId,
      documentId: read.documentId,
      ids: loaded.asked.size,
      streams: streams.length,
      answered,
      bytes,
      busyMs: Math.round(busyMs),
    });
  }
}

const requestPush = coalescedLoader<LoadedPush>({
  load: loadPush,
  deliver: deliverPush,
  onError: (key, error) => logError("live.amendments", error, { key }),
});

function onCommitted(message: LiveMessage): void {
  if (!isAmendmentPushEvent(message)) return;
  const key = pushKey(message.assemblyId, message.documentId!);
  let asked = askedByKey.get(key);
  if (!asked) {
    asked = new Map();
    askedByKey.set(key, asked);
  }
  asked.set(message.entityId, [
    ...(asked.get(message.entityId) ?? []),
    message,
  ]);
  requestPush(key);
}

/**
 * Pushes to one stream, as `actor` reads them, the amendments each
 * committed change of the assembly touched. Nothing is loaded for an
 * assembly no stream follows.
 */
export function subscribeToAmendmentPushes(
  assemblyId: string,
  actor: Actor,
  deliver: AmendmentPushDeliver,
): () => void {
  let set = listeners.get(assemblyId);
  if (!set) {
    set = new Set();
    listeners.set(assemblyId, set);
  }
  const listener: PushListener = { actor, deliver };
  set.add(listener);
  if (!hubSubscriptions.has(assemblyId)) {
    hubSubscriptions.set(
      assemblyId,
      subscribeToAssembly(assemblyId, onCommitted),
    );
  }
  let subscribed = true;
  return () => {
    if (!subscribed) return;
    subscribed = false;
    const current = listeners.get(assemblyId);
    current?.delete(listener);
    if (current && current.size > 0) return;
    listeners.delete(assemblyId);
    hubSubscriptions.get(assemblyId)?.();
    hubSubscriptions.delete(assemblyId);
  };
}
