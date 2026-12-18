import { startNotifications } from "../utils/notifications/runner";

/**
 * The email sender (server/utils/notifications/runner.ts): sends what the
 * outbox queues. It starts here, after the live hub (server/plugins/live.ts),
 * as it always did; the daily summaries' schedule and the `close` that
 * stops both (stopNotifications) are in server/plugins/jobs.ts, where they
 * keep their place among the other jobs' (ARQ-41).
 */
export default defineNitroPlugin(() => {
  // No DATABASE_URL guard (ARQ-44): this plugin reaches server/db, which
  // throws at boot without it (requireDatabaseUrl), so a guard never ran.
  // Not awaited: Nitro does not await plugins, and the start logs its own
  // problems instead of throwing.
  void startNotifications();
});
