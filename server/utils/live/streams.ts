/**
 * The SSE streams open in this process (GET .../live), so a shutdown can
 * close them (OPS-5). Nitro's graceful shutdown waits for every connection
 * to end before its `close` hooks (`NITRO_SHUTDOWN_TIMEOUT`), and a stream
 * never ends by itself: with one phone connected, the old container kept
 * refusing requests until Docker killed it, and neither the live hub nor
 * pg-boss stopped in order. The plugin server/plugins/live.ts closes them
 * all on SIGTERM; the clients reconnect on their own (`ready` resyncs).
 */

const closers = new Set<() => void>();

/** Registers a stream's cleanup; returns what unregisters it. */
export function trackLiveStream(close: () => void): () => void {
  closers.add(close);
  return () => {
    closers.delete(close);
  };
}

/** Closes every stream open now; answers how many it closed. */
export function closeAllLiveStreams(): number {
  const open = [...closers];
  closers.clear();
  for (const close of open) {
    try {
      close();
    } catch {
      // One stream that fails to close never keeps the others open.
    }
  }
  return open.length;
}

/** How many streams are open now (tests and logs). */
export function openLiveStreamCount(): number {
  return closers.size;
}
