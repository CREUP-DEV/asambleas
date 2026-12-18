import { EventEmitter } from "node:events";
import pg from "pg";
import { databaseUrl } from "../core/env";
import { logError, logInfo, logWarn } from "../core/logger";
import { LIVE_CHANNEL, type LiveMessage } from "./notify";

/**
 * Fans Postgres notifications out to the SSE streams of this process; the
 * sending half is ./notify. Each process LISTENs on its own connection, so
 * the notices would reach the streams of several app instances, but the live
 * layer assumes one Nitro process: presence (presence.ts), the pointer and
 * the scroll (scroll.ts), the online count (online.ts) and the projection's
 * control (projectionControl.ts) live in this process's memory and would
 * only reach its own streams. No Redis involved.
 */
const emitter = new EventEmitter();
emitter.setMaxListeners(0);

/** The emitter key of subscribeToAll (assembly ids are cuids, never this). */
const ANY_ASSEMBLY = "*";

const INITIAL_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;

let client: pg.Client | null = null;
let stopped = false;
let retryDelay = INITIAL_RETRY_MS;
/** The one pending reconnect; there is never more than one. */
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * A connection failed since the last LISTEN: whatever was committed
 * meanwhile never reached the streams, so the next LISTEN tells them to
 * refetch (resyncStreams).
 */
let missedNotices = false;

async function connect(): Promise<void> {
  const connectionString = databaseUrl();
  if (!connectionString || stopped) return;

  // TCP keepalive finds a connection that died without closing (a
  // half-open socket), which would otherwise wait for nothing in silence.
  const next = new pg.Client({
    connectionString,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  });

  // A failed connection can report itself up to three times ("error", "end"
  // and the rejected connect). Only the first counts: answering each one
  // used to schedule three reconnects per failure, which multiplied every
  // round while the database was down until the process ran out of memory.
  let failed = false;
  const fail = (error?: unknown) => {
    if (failed) return;
    failed = true;
    missedNotices = true;
    if (error !== undefined) logError("live.hub", error);
    retire(next);
    scheduleReconnect();
  };

  next.on("notification", (notification) => {
    if (notification.channel !== LIVE_CHANNEL || !notification.payload) return;
    try {
      const message = JSON.parse(notification.payload) as LiveMessage;
      emitter.emit(message.assemblyId, message);
      emitter.emit(ANY_ASSEMBLY, message);
    } catch (error) {
      logWarn("live.hub", { reason: "invalid payload", error: String(error) });
    }
  });
  next.on("error", (error) => fail(error));
  next.on("end", () => fail());

  try {
    await next.connect();
    await next.query(`LISTEN ${LIVE_CHANNEL}`);
    if (failed || stopped) {
      if (!failed) retire(next);
      return;
    }
    client = next;
    retryDelay = INITIAL_RETRY_MS;
    logInfo("live.hub", { message: "listening" });
    if (missedNotices) {
      missedNotices = false;
      resyncStreams();
    }
  } catch (error) {
    fail(error);
  }
}

/**
 * Back to LISTEN after a failed connection: the notifications sent while
 * it was down are gone, so every assembly with open streams gets one
 * `poll`, the synthetic change clients already take as "refetch everything
 * once" (useAssemblyLive; pages other than the Mesa's spread it over
 * LIVE_SPREAD_MS). The streams stay open, so nobody reconnects: one
 * refetch per page, only after a real failure. subscribeToAll's listeners
 * (the email sender, the documentation packages) are not told.
 */
function resyncStreams(): void {
  const assemblyIds = emitter
    .eventNames()
    .filter(
      (name): name is string =>
        typeof name === "string" && name !== ANY_ASSEMBLY,
    );
  for (const assemblyId of assemblyIds) {
    const message: LiveMessage = {
      assemblyId,
      entityType: "assembly",
      entityId: assemblyId,
      type: "poll",
    };
    emitter.emit(assemblyId, message);
  }
  logWarn("live.hub", {
    reason: "listening again; open streams told to refetch",
    assemblies: assemblyIds.length,
  });
}

/**
 * Drops a client for good. A late "error" on it must still have a listener,
 * or Node throws it as an uncaught exception.
 */
function retire(old: pg.Client): void {
  if (client === old) client = null;
  old.removeAllListeners();
  old.on("error", () => undefined);
  old.end().catch(() => undefined);
}

function scheduleReconnect(): void {
  if (stopped || reconnectTimer) return;
  const delay = retryDelay;
  retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connect();
  }, delay);
}

export async function startLiveHub(): Promise<void> {
  stopped = false;
  if (!client && !reconnectTimer) await connect();
}

export async function stopLiveHub(): Promise<void> {
  stopped = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  retryDelay = INITIAL_RETRY_MS;
  missedNotices = false;
  const current = client;
  client = null;
  if (current) {
    current.removeAllListeners();
    current.on("error", () => undefined);
    await current.end().catch(() => undefined);
  }
}

export function subscribeToAssembly(
  assemblyId: string,
  listener: (message: LiveMessage) => void,
): () => void {
  emitter.on(assemblyId, listener);
  return () => emitter.off(assemblyId, listener);
}

/**
 * Every committed event of every assembly, in this process: the email
 * sender wakes up with it (server/utils/notifications/runner.ts).
 */
export function subscribeToAll(
  listener: (message: LiveMessage) => void,
): () => void {
  emitter.on(ANY_ASSEMBLY, listener);
  return () => emitter.off(ANY_ASSEMBLY, listener);
}
