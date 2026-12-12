import type { MaybeRefOrGetter, Ref } from "vue";
import type {
  LiveEventDto,
  LivePointerDto,
  LiveScrollDto,
  LiveStateDto,
  LiveTallyDto,
} from "~~/shared/types/api";
import {
  LIVE_ONLINE_JITTER_MS,
  LIVE_WATCHDOG_TICK_MS,
  isLiveStreamStale,
  shouldReopenOnOnline,
  shouldReopenOnRestore,
  shouldReopenOnShow,
} from "./-watchdog";
import { liveChannels } from "./-channels";
import { fallbackPollDelay } from "./-fallbackPoll";
import { dedupeLiveEvents, holdLiveBatch } from "./-hiddenHold";
import { liveStatePushTracker } from "./-liveState";
import type { AmendmentPushTracker } from "./-amendmentPushes";
import { checkForNewVersion } from "~/composables/shell/newVersion";
import {
  readyServerNow,
  recordServerTime,
} from "~/composables/time/serverClock";
import { sessionFailureAction } from "~/middleware/-session";

/** Quiet period before a burst of changes is delivered as one batch. */
const DEBOUNCE_MS = 300;
/** A steady stream of changes is still delivered at least this often. */
const MAX_WAIT_MS = 1_500;
/** First reconnect delay; it doubles on every failure up to the cap. */
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
/**
 * Consecutive failures after which the client also polls, ever less often
 * (fallbackPollDelay: 15 s, 30 s, then every 60 s).
 */
const FAILURES_BEFORE_POLLING = 3;

/** The synthetic event delivered when the client must refetch everything. */
export function livePollEvent(assemblyId: string): LiveEventDto {
  return { type: "poll", entityType: "assembly", entityId: assemblyId };
}

function parseChange(data: unknown): LiveEventDto | null {
  if (typeof data !== "string") return null;
  try {
    const value = JSON.parse(data) as Partial<LiveEventDto> | null;
    if (
      !value ||
      typeof value.type !== "string" ||
      typeof value.entityType !== "string" ||
      typeof value.entityId !== "string"
    ) {
      return null;
    }
    return {
      type: value.type,
      entityType: value.entityType,
      entityId: value.entityId,
      ...(typeof value.documentId === "string"
        ? { documentId: value.documentId }
        : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Live updates of one assembly through GET /api/assemblies/{id}/live (SSE).
 *
 * - Bursts are coalesced: `onChange` receives the distinct events of a burst
 *   once things settle for 300 ms (at most 1.5 s after the first one).
 * - Lost connections reconnect with exponential backoff. After 3 failures in a
 *   row it also polls: `onChange` receives a single
 *   `{ type: "poll", entityType: "assembly", entityId }` event, meaning
 *   "refetch everything", after 15 s, then 30 s, then every 60 s, with
 *   jitter (./-fallbackPoll.ts). It keeps trying the stream and stops
 *   polling as soon as the stream is back, which starts the count again.
 * - Once the stream is ready a `poll` event is delivered too: after a
 *   reconnection, since changes made while disconnected were never received,
 *   and after the first connection, since changes made between the page's
 *   own fetch and the stream's `ready` were never sent. Always: the stream
 *   has no replay, and nothing the server writes with every change is
 *   ordered by commit, so `ready` cannot say "nothing changed since".
 * - A hidden page that holds (`holdWhileHidden`) hands nothing to
 *   `onChange` while hidden: it keeps the batches (./-hiddenHold.ts) and
 *   hands them over as one when shown again, or drops them when it reopens
 *   the stream then (its `ready` polls); its fallback poll waits too, and
 *   catches up once on showing. Pushes (`state`, `scroll`…) still apply as
 *   they come: they cost no request.
 * - A stream that died in silence is found (./-watchdog.ts): the server
 *   sends a `ping` every 25 s, and a visible page that heard nothing for a
 *   minute counts it as a failure and reconnects. A page shown again after
 *   a long hide whose stream missed a heartbeat, a page restored from the
 *   browser's cache and a network that comes back reopen it at once (but
 *   not a stream opened and ready since it went: shouldReopenOnOnline). So
 *   `connected` stays true only while messages keep arriving.
 * - Client-only. Closes the stream when the id changes and when the calling
 *   scope (component) is disposed. An undefined id means "not connected".
 *
 * Events carry ids only; refetch through the normal endpoints. The one
 * exception is the live state, the same for every reader: a page with
 * `onState` gets it pushed after each `live_changed` and reads it only
 * when `statePushed()` says a push did not cover the batch.
 */
export function useAssemblyLive(
  assemblyId: MaybeRefOrGetter<string | undefined>,
  onChange: (events: LiveEventDto[]) => void,
  options: {
    /**
     * Where the Mesa has the document in debate scrolled, as it moves (the
     * stream's `scroll` events; the projection follows them). Never
     * batched: each one is delivered as it comes.
     */
    onScroll?: (scroll: LiveScrollDto) => void;
    /** What the Mesa's pointer does on that document (`pointer` events). */
    onPointer?: (pointer: LivePointerDto) => void;
    /**
     * A secret vote's running count (`tally` events). The stream carries
     * only the pushes whose handler is given here (liveChannels).
     */
    onTally?: (tally: LiveTallyDto) => void;
    /**
     * The live state after each `live_changed` (`state` events), as it
     * comes, never batched nor spread. A push with a point vote's question
     * taken out (`voteQuestionRedacted`) is not handed over: the page reads
     * the state for its reader, as before (`statePushed`).
     */
    onState?: (state: LiveStateDto) => void;
    /**
     * Keeps the amendments the stream pushes (`amendments` events) and the
     * changes they answer, for the room's copies of a document's list
     * (./-amendmentPushes.ts): the stream asks for them only when given.
     */
    amendmentPushes?: AmendmentPushTracker;
    /**
     * Up to how long this client waits before handing a batch to
     * `onChange` (user's decision of 2026-11-20): a delay drawn once per
     * page, the same for every batch so they keep their order. Every
     * client of the room refetching at the same instant is what loaded the
     * server; spread over a second, the same requests no longer queue.
     * 0 (the default) delivers at once.
     */
    spreadMs?: () => number;
    /**
     * Whether a hidden page holds its batches until it is shown again
     * (./-hiddenHold.ts) and pauses its fallback poll meanwhile. By
     * default, a page that spreads its batches (`spreadMs` above 0: a
     * reader of the room) does; the Mesa's console and the projection,
     * which deliver at once, never do, since Windows reports a window
     * that another one covers as hidden while the room may still see it.
     */
    holdWhileHidden?: () => boolean;
  } = {},
): {
  connected: Readonly<Ref<boolean>>;
  polling: Readonly<Ref<boolean>>;
  expired: Readonly<Ref<boolean>>;
  /**
   * Whether the page may skip reading the live state for the `live`
   * changes of a batch: the stream is connected, follows `state`
   * (`onState`), and every `live` change it delivered was followed by a
   * state handed to `onState` (liveStatePushTracker). Never for a `poll`,
   * which the page reads for in any case.
   */
  statePushed: () => boolean;
} {
  const connected = ref(false);
  const polling = ref(false);
  /**
   * The session is gone (user's decision of 2026-11-20): the stream stops
   * reconnecting and polling, which only got 401s, until the page reloads.
   */
  const expired = ref(false);
  const statePushes = liveStatePushTracker();
  const result = {
    connected: readonly(connected),
    polling: readonly(polling),
    expired: readonly(expired),
    statePushed: () =>
      Boolean(options.onState) && connected.value && statePushes.covered(),
  };
  const nuxtApp = useNuxtApp();
  /**
   * The pushes this page follows (`?channels=`): the server sends the
   * others to nobody that has no handler for them, so a phone never
   * receives the Mesa's pointer, which only the projection draws.
   */
  const channels = liveChannels(options);

  let source: EventSource | null = null;
  let activeId: string | undefined;
  /**
   * Bumped on every teardown so handlers of a closed stream do nothing; a
   * stream replaced within the same generation (reopen) is told by `source`.
   */
  let generation = 0;
  let failures = 0;
  let missedChanges = false;
  let pending: LiveEventDto[] = [];
  /** When the open stream last delivered anything (ready, change or ping). */
  let lastMessageAt = 0;
  /** When the current stream was opened (null until one is). */
  let openedAt: number | null = null;
  /** When the page was hidden, while it is. */
  let hiddenAt: number | null =
    document.visibilityState === "hidden" ? Date.now() : null;

  /** What a hidden page holds for when it is shown (holdWhileHidden). */
  let held: LiveEventDto[] = [];
  /** Fallback polls already made since polling started (fallbackPollDelay). */
  let pollStep = 0;
  /** A fallback poll fell due while the page held: it runs on showing. */
  let pollDue = false;

  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let maxWaitTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let watchdogTimer: ReturnType<typeof setInterval> | undefined;

  function clearFlushTimers(): void {
    clearTimeout(flushTimer);
    clearTimeout(maxWaitTimer);
    flushTimer = undefined;
    maxWaitTimer = undefined;
  }

  /** This page's share of the spread (spreadMs), drawn once. */
  const spreadShare = Math.random();

  /** Whether this page, hidden now, holds its batches (holdWhileHidden). */
  function holding(): boolean {
    if (document.visibilityState !== "hidden") return false;
    const hold =
      options.holdWhileHidden ?? (() => (options.spreadMs?.() ?? 0) > 0);
    return hold();
  }

  function handOver(batch: LiveEventDto[]): void {
    if (holding()) {
      // Nobody looks at it: keep the batch for when the page is shown.
      if (activeId) held = holdLiveBatch(held, batch, livePollEvent(activeId));
      return;
    }
    try {
      onChange(batch);
    } catch (error) {
      console.error("[live] change handler failed", error);
    }
  }

  function deliver(): void {
    clearFlushTimers();
    if (pending.length === 0) return;
    const batch = dedupeLiveEvents(pending);
    pending = [];
    const delay = Math.round(
      spreadShare * Math.max(0, options.spreadMs?.() ?? 0),
    );
    if (delay === 0) {
      handOver(batch);
      return;
    }
    const gen = generation;
    setTimeout(() => {
      // The stream was closed meanwhile (another assembly, or the page left).
      if (gen === generation) handOver(batch);
    }, delay);
  }

  function enqueue(event: LiveEventDto): void {
    pending.push(event);
    clearTimeout(flushTimer);
    flushTimer = setTimeout(deliver, DEBOUNCE_MS);
    maxWaitTimer ??= setTimeout(deliver, MAX_WAIT_MS);
  }

  /**
   * Arms the next fallback poll, ever further apart (fallbackPollDelay). A
   * poll that falls due while the page holds is not made: it waits for the
   * page to be shown (catchUpOnShow), and so does the next one.
   */
  function armPoll(id: string): void {
    clearTimeout(pollTimer);
    const gen = generation;
    pollTimer = setTimeout(
      () => {
        pollTimer = undefined;
        if (gen !== generation || !polling.value) return;
        pollStep += 1;
        if (holding()) {
          pollDue = true;
          return;
        }
        enqueue(livePollEvent(id));
        armPoll(id);
      },
      fallbackPollDelay(pollStep, Math.random()),
    );
  }

  function startPolling(id: string): void {
    polling.value = true;
    // Already polling, or a poll waits for the page to be shown.
    if (pollTimer || pollDue) return;
    armPoll(id);
  }

  function stopPolling(): void {
    clearTimeout(pollTimer);
    pollTimer = undefined;
    pollStep = 0;
    pollDue = false;
    polling.value = false;
  }

  function closeSource(): void {
    source?.close();
    source = null;
  }

  function scheduleReconnect(id: string, gen: number): void {
    clearTimeout(reconnectTimer);
    const exponent = Math.min(failures - 1, 10);
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** exponent, RECONNECT_MAX_MS);
    // Jitter keeps a room full of delegates from reconnecting in lockstep.
    const jittered = delay * (0.8 + Math.random() * 0.4);
    reconnectTimer = setTimeout(() => {
      if (gen === generation) open(id, gen);
    }, jittered);
  }

  /**
   * A stream that failed (an error, or silence): drop it, mark the gap for
   * the next `ready` and retry with backoff, polling after a few failures.
   */
  function fail(id: string, gen: number): void {
    // Take over from the browser's own retry, so the backoff and the
    // failure count stay under our control.
    closeSource();
    connected.value = false;
    missedChanges = true;
    failures += 1;
    if (failures >= FAILURES_BEFORE_POLLING) {
      startPolling(id);
      void checkSession(gen);
    }
    scheduleReconnect(id, gen);
  }

  /**
   * A stream cannot tell why it failed. Past a few failures, ask whether
   * the session still exists: once the server says it is gone, every
   * reconnection and every poll would only get a 401, so both stop and the
   * page says so (`expired`). A network error or a 5xx says nothing.
   */
  async function checkSession(gen: number): Promise<void> {
    try {
      await readFetch("/api/auth/session");
    } catch (error) {
      if (gen !== generation) return;
      if (sessionFailureAction(error) !== "redirect") return;
      expired.value = true;
      teardown();
    }
  }

  /**
   * Reopens the stream without counting a failure (the page is back, or the
   * network): now, or after `delayMs`. The next `ready` refetches.
   */
  function reopen(delayMs = 0): void {
    const id = activeId;
    if (!id || expired.value) return;
    const gen = generation;
    closeSource();
    clearTimeout(reconnectTimer);
    connected.value = false;
    missedChanges = true;
    if (delayMs <= 0) {
      open(id, gen);
      return;
    }
    reconnectTimer = setTimeout(() => {
      if (gen === generation) open(id, gen);
    }, delayMs);
  }

  function open(id: string, gen: number): void {
    closeSource();
    // The silence is counted from the moment the stream opens.
    lastMessageAt = Date.now();
    openedAt = lastMessageAt;
    let stream: EventSource;
    try {
      stream = new EventSource(
        `/api/assemblies/${encodeURIComponent(id)}/live?channels=${channels}`,
        { withCredentials: true },
      );
    } catch {
      failures += 1;
      if (failures >= FAILURES_BEFORE_POLLING) startPolling(id);
      scheduleReconnect(id, gen);
      return;
    }
    source = stream;
    // Nothing this stream pushed yet: a page reads the live state until it
    // does.
    statePushes.reset();
    options.amendmentPushes?.reset();

    stream.addEventListener("ready", (message) => {
      if (gen !== generation || source !== stream) return;
      lastMessageAt = Date.now();
      // The server's time sets the turn timers' clock (SAL-9).
      recordServerTime(readyServerNow(message.data), lastMessageAt);
      connected.value = true;
      const resync = missedChanges;
      failures = 0;
      missedChanges = false;
      stopPolling();
      if (resync) {
        enqueue(livePollEvent(id));
        // A deploy restarts the app and drops every stream: a stream back
        // after missing changes looks for a new version at once.
        void checkForNewVersion(nuxtApp);
      }
    });

    stream.addEventListener("change", (event) => {
      if (gen !== generation || source !== stream) return;
      lastMessageAt = Date.now();
      const change = parseChange((event as MessageEvent).data);
      if (change) {
        statePushes.change(change);
        options.amendmentPushes?.change(change);
        enqueue(change);
      }
    });

    // The amendments some changes touched, as this reader reads them
    // (server/utils/live/amendmentsPush.ts): after those changes.
    stream.addEventListener("amendments", (event) => {
      if (gen !== generation || source !== stream) return;
      lastMessageAt = Date.now();
      options.amendmentPushes?.push((event as MessageEvent).data);
    });

    // The live state after a `live_changed` (server/utils/live/statePush.ts),
    // which always follows that change on the stream.
    stream.addEventListener("state", (event) => {
      if (gen !== generation || source !== stream) return;
      lastMessageAt = Date.now();
      if (!options.onState) return;
      const state = statePushes.push((event as MessageEvent).data);
      if (!state) return;
      try {
        options.onState(state);
      } catch (error) {
        console.error("[live] state handler failed", error);
      }
    });

    stream.addEventListener("scroll", (event) => {
      if (gen !== generation || source !== stream) return;
      lastMessageAt = Date.now();
      if (!options.onScroll) return;
      try {
        options.onScroll(
          JSON.parse((event as MessageEvent).data as string) as LiveScrollDto,
        );
      } catch {
        // A malformed position is dropped; the next one comes soon.
      }
    });

    stream.addEventListener("tally", (event) => {
      if (gen !== generation || source !== stream) return;
      lastMessageAt = Date.now();
      if (!options.onTally) return;
      try {
        options.onTally(
          JSON.parse((event as MessageEvent).data as string) as LiveTallyDto,
        );
      } catch {
        // A malformed one is dropped; the next ballot sends it again.
      }
    });

    stream.addEventListener("pointer", (event) => {
      if (gen !== generation || source !== stream) return;
      lastMessageAt = Date.now();
      if (!options.onPointer) return;
      try {
        options.onPointer(
          JSON.parse((event as MessageEvent).data as string) as LivePointerDto,
        );
      } catch {
        // A malformed one is dropped.
      }
    });

    // The heartbeat: nothing to deliver, only proof the stream is alive,
    // and the server's time (SAL-9; a malformed one is ignored).
    stream.addEventListener("ping", (message) => {
      if (gen !== generation || source !== stream) return;
      lastMessageAt = Date.now();
      recordServerTime((message as MessageEvent).data, lastMessageAt);
    });

    stream.addEventListener("error", () => {
      if (gen !== generation || source !== stream) return;
      fail(id, gen);
    });
  }

  function watchdogTick(): void {
    if (!activeId) return;
    const stale = isLiveStreamStale({
      now: Date.now(),
      lastMessageAt,
      visible: document.visibilityState === "visible",
      streaming: source !== null,
    });
    if (stale) fail(activeId, generation);
  }

  function teardown(): void {
    generation += 1;
    closeSource();
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    clearInterval(watchdogTimer);
    watchdogTimer = undefined;
    stopPolling();
    clearFlushTimers();
    pending = [];
    held = [];
    failures = 0;
    missedChanges = false;
    connected.value = false;
    activeId = undefined;
  }

  function connect(id: string): void {
    teardown();
    if (expired.value) return;
    activeId = id;
    // The stream has no replay: anything recorded since the page fetched its
    // data and before `ready` is lost, so resync once the stream is ready.
    missedChanges = true;
    open(id, generation);
    watchdogTimer = setInterval(watchdogTick, LIVE_WATCHDOG_TICK_MS);
  }

  /** When the browser last went offline (shouldReopenOnOnline). */
  let lastOfflineAt: number | null = null;
  function onOffline(): void {
    lastOfflineAt = Date.now();
  }

  // Back online: the old socket may be dead even if it looks open, so
  // reopen, a little apart from everyone else in the room; but not a
  // stream opened and ready since the network went (shouldReopenOnOnline).
  function onOnline(): void {
    if (
      !shouldReopenOnOnline({
        connected: connected.value,
        openedAt,
        lastOfflineAt,
      })
    )
      return;
    reopen(Math.random() * LIVE_ONLINE_JITTER_MS);
  }

  function onVisibilityChange(): void {
    if (document.visibilityState !== "visible") {
      hiddenAt ??= Date.now();
      return;
    }
    const since = hiddenAt;
    hiddenAt = null;
    const reopening =
      Boolean(activeId) &&
      shouldReopenOnShow({
        now: Date.now(),
        hiddenAt: since,
        lastMessageAt,
        streaming: source !== null,
      });
    if (reopening) reopen();
    catchUpOnShow(reopening);
  }

  /**
   * The page is shown again: it hands over what it held while hidden as one
   * batch, with the fallback poll that fell due meanwhile, and polls on as
   * before. A stream reopened now polls at its `ready`, which covers both:
   * they are dropped.
   */
  function catchUpOnShow(reopening: boolean): void {
    const id = activeId;
    let batch = held;
    held = [];
    if (!id) return;
    if (pollDue) {
      // A poll refetches everything: it takes the place of what was held.
      pollDue = false;
      batch = [livePollEvent(id)];
      if (polling.value) armPoll(id);
    }
    if (reopening || batch.length === 0) return;
    handOver(batch);
  }

  // Restored from the browser's page cache: whatever the stream was, it
  // missed everything in between. The visibility handler may have reopened
  // it a moment ago (browsers fire the two in either order): one is enough.
  function onPageShow(event: PageTransitionEvent): void {
    if (
      shouldReopenOnRestore({
        persisted: event.persisted,
        now: Date.now(),
        openedAt,
      })
    ) {
      reopen();
    }
  }

  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pageshow", onPageShow);

  const stopWatch = watch(
    () => toValue(assemblyId),
    (id) => {
      if (id === activeId) return;
      if (id) connect(id);
      else teardown();
    },
    { immediate: true },
  );

  if (getCurrentScope()) {
    onScopeDispose(() => {
      stopWatch();
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pageshow", onPageShow);
      teardown();
    });
  }

  return result;
}
