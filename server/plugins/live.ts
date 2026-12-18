import { databaseUrl, nitroShutdownDisabled } from "../utils/core/env";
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
  if (import.meta.dev || nitroShutdownDisabled()) return;
  for (const signal of signals) {
    process.once(signal, () => {
      const closed = closeAllLiveStreams();
      if (closed > 0) logInfo("live.shutdown", { signal, closed });
    });
  }
}

export default defineNitroPlugin(async (nitroApp) => {
  // Kept (ARQ-44): unlike the other plugins, this one does not reach
  // server/db, which is what throws at boot without DATABASE_URL.
  if (!databaseUrl()) {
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
