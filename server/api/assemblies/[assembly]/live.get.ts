import {
  createEvent,
  createEventStream,
  defineEventHandler,
  getQuery,
  type EventStreamMessage,
} from "h3";
import { toLiveEventDto } from "../../../utils/domain/assemblies";
import type { AuthEventContext } from "../../../utils/auth/requireAuth";
import { liveMessageReaches } from "../../../utils/live/audienceFilter";
import { subscribeToAssembly } from "../../../utils/live/hub";
import {
  subscribeToLivePointer,
  subscribeToLiveScroll,
  subscribeToLiveTally,
} from "../../../utils/live/scroll";
import { markSeen } from "../../../utils/live/online";
import { trackLiveStream } from "../../../utils/live/streams";
import { subscribeToLiveState } from "../../../utils/live/statePush";
import { subscribeToAmendmentPushes } from "../../../utils/live/amendmentsPush";
import {
  LIVE_HEARTBEAT_INTERVAL_MS,
  liveHeartbeat,
  livePushChannels,
  serializeOnce,
} from "../../../utils/live/sse";
import { resolveAssemblyRoute } from "../../../utils/domain/assemblyRoute";
import { requireActor } from "../../../utils/domain/actor";
import {
  checkLiveActor,
  createLiveActorSchedule,
  liveActorFingerprint,
} from "../../../utils/live/streamActor";

/** Reconnection delay suggested to EventSource clients. */
const RETRY_MS = 5_000;

/**
 * Live updates of one assembly as server-sent events:
 * - `ready` once connected, with the server's time (`serverNow`, epoch ms),
 *   which with the pings' sets the clients' turn timers (SAL-9);
 * - `change` with a LiveEventDto for every recorded event (ids only: clients
 *   refetch through the permission-checked endpoints), but an amendment
 *   event whose audience leaves this actor out (a draft or an unpublished
 *   amendment it cannot see: liveMessageReaches; the actor is the one the
 *   stream opened with, checked again on the heartbeat);
 * - `scroll` with a LiveScrollDto whenever the Mesa scrolls the document in
 *   debate (server/utils/live/scroll.ts), never recorded;
 * - `pointer` with a LivePointerDto as the Mesa points or draws on it;
 * - `tally` with a LiveTallyDto as the Mesa counts a secret vote;
 * - `state` with a LiveStatePushDto after each `live_changed`: the live
 *   state itself, the same for every reader, loaded once for every stream
 *   (server/utils/live/statePush.ts), with a point vote's question taken
 *   out unless its item's title is public (`voteQuestionRedacted`). It
 *   always follows the `change` it answers;
 * - `amendments` with a LiveAmendmentsPushDto after the events of
 *   PARTIAL_AMENDMENT_TYPES this stream was told of: the amendments they
 *   touched as this stream's actor reads them, what GET .../amendments?ids=
 *   would answer it, loaded once for every stream
 *   (server/utils/live/amendmentsPush.ts). Always after those `change`s;
 * - a `ping` heartbeat every 25 s (liveHeartbeat), which clients use to
 *   tell a live stream from one that died in silence, and which keeps the
 *   viewer online (server/utils/live/online.ts) while the page stays open.
 *   Every few pings (server/utils/live/streamActor.ts) the stream resolves
 *   its actor again, as a new request would, and closes when the session
 *   is gone, the account lost access or its role, permissions, member or
 *   impersonation changed: the client reconnects as whoever it is now, or
 *   gets a 401 and says the session expired. A check that fails for
 *   another reason (the database) keeps the stream open; the ping never
 *   waits for the check.
 * `?channels=` lists which of `scroll`, `pointer`, `tally`, `state` and
 * `amendments` the page follows (livePushChannels); without it, the first
 * three. Each message is serialized once for every stream (serializeOnce),
 * but `amendments`, which is each stream's own.
 */
export default defineEventHandler(async (event) => {
  // Resolve first, so a 401 or 404 still answers as plain JSON.
  const { actor, assembly } = await resolveAssemblyRoute(event);
  const channels = livePushChannels(getQuery(event).channels);

  const stream = createEventStream(event);
  // Never await a push before send(): nothing reads the stream until then.
  // Writes to a dropped connection reject, so every push is caught here.
  const push = (message: EventStreamMessage) => {
    stream.push(message).catch(() => undefined);
  };

  const unsubscribes: (() => void)[] = [
    subscribeToAssembly(assembly.id, (message) => {
      if (!liveMessageReaches(actor, message)) return;
      push({ event: "change", data: serializeOnce(message, toLiveEventDto) });
    }),
  ];
  if (channels.has("state")) {
    unsubscribes.push(
      subscribeToLiveState(assembly.id, (state) => {
        push({ event: "state", data: serializeOnce(state) });
      }),
    );
  }
  if (channels.has("amendments")) {
    unsubscribes.push(
      subscribeToAmendmentPushes(assembly.id, actor, (amendments) => {
        // Each stream's own answer: serialized once, for it. Its length
        // goes to the slow push's log (amendmentsPush.ts).
        const data = JSON.stringify(amendments);
        push({ event: "amendments", data });
        return data.length;
      }),
    );
  }
  if (channels.has("scroll")) {
    unsubscribes.push(
      subscribeToLiveScroll(assembly.id, (scroll) => {
        push({ event: "scroll", data: serializeOnce(scroll) });
      }),
    );
  }
  if (channels.has("tally")) {
    unsubscribes.push(
      subscribeToLiveTally(assembly.id, (tally) => {
        push({ event: "tally", data: serializeOnce(tally) });
      }),
    );
  }
  if (channels.has("pointer")) {
    unsubscribes.push(
      subscribeToLivePointer(assembly.id, (pointer) => {
        push({ event: "pointer", data: serializeOnce(pointer) });
      }),
    );
  }
  // A page with the stream open keeps its person online while idle; the
  // real user, never the account an Admin acts as.
  const viewerId = (event.context as AuthEventContext).realUser?.id ?? null;
  // The actor is resolved again on a fresh event over the same request, with
  // an empty context: requireActor would otherwise answer the cached one.
  const fingerprint = liveActorFingerprint(actor);
  const actorSchedule = createLiveActorSchedule({
    check: () =>
      checkLiveActor(fingerprint, () =>
        requireActor(createEvent(event.node.req, event.node.res)),
      ),
  });
  const heartbeat = setInterval(() => {
    // The ping carries nothing, so it never waits for the check: a slow
    // database must not silence the stream past the client's watchdog.
    push(liveHeartbeat());
    void actorSchedule.beat().then((action) => {
      if (cleaned) return;
      if (action === "close") cleanup();
      else if (action === "ping" && viewerId) markSeen(viewerId);
    });
  }, LIVE_HEARTBEAT_INTERVAL_MS);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    untrack();
    clearInterval(heartbeat);
    for (const unsubscribe of unsubscribes) unsubscribe();
    stream.close().catch(() => undefined);
  };
  // A shutdown closes it (closeAllLiveStreams on SIGTERM, OPS-5), so the
  // server stops in order instead of waiting for it.
  const untrack = trackLiveStream(cleanup);
  stream.onClosed(cleanup);
  // onClosed only fires when the writer closes cleanly; also watch the socket.
  event.node.req.on("close", cleanup);

  push({
    event: "ready",
    retry: RETRY_MS,
    // serverNow: the server's clock, which the turn timers follow (SAL-9).
    data: JSON.stringify({ assemblyId: assembly.id, serverNow: Date.now() }),
  });
  return stream.send();
});
