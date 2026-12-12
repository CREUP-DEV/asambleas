import { logInfo, logWarn } from "../utils/core/logger";
import { startLiveHub, stopLiveHub } from "../utils/live/hub";
import { closeAllLiveStreams } from "../utils/live/streams";

/**
 * On a shutdown signal, before Nitro's graceful shutdown (registered after
 * the plugins, so it hears the signal later): the open SSE streams close at
 * once, so the shutdown no longer waits `NITRO_SHUTDOWN_TIMEOUT` for them
 * and the `close` hooks (the hub, pg-boss) run in order before Docker's
 * SIGKILL (OPS-5). Clients reconnect to the new container on their own.
 */
export function closeStreamsOnShutdown(
  signals: readonly NodeJS.Signals[] = ["SIGTERM", "SIGINT"],
): void {
  // A listener of its own would take the signal's default exit away when
  // Nitro's graceful shutdown is off: then nothing is added. Nor in
  // development, where a first Ctrl+C must stop the server as before.
  if (import.meta.dev || process.env.NITRO_SHUTDOWN_DISABLED) return;
  for (const signal of signals) {
    process.once(signal, () => {
      const closed = closeAllLiveStreams();
      if (closed > 0) logInfo("live.shutdown", { signal, closed });
    });
  }
}

export default defineNitroPlugin(async (nitroApp) => {
  if (!process.env.DATABASE_URL) {
    logWarn("live.init", {
      reason: "DATABASE_URL not set, live updates disabled",
    });
    return;
  }
  closeStreamsOnShutdown();
  await startLiveHub();
  nitroApp.hooks.hook("close", async () => {
    closeAllLiveStreams();
    await stopLiveHub();
  });
});
