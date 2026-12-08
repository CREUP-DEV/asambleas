import { logWarn } from "../utils/core/logger";
import { onExportQueueStart } from "../utils/export/queue";
import {
  startDigestSchedule,
  startNotifications,
  stopNotifications,
} from "../utils/notifications/runner";

/**
 * The email notifications (server/utils/notifications/runner.ts): sends
 * what the outbox queues and the daily summaries, whose schedule runs on
 * the export queue's pg-boss instance, the app's only one. Without
 * DATABASE_URL there is nothing to read.
 */
export default defineNitroPlugin((nitroApp) => {
  if (!process.env.DATABASE_URL) {
    logWarn("email.runner", { reason: "DATABASE_URL not set" });
    return;
  }
  // Not awaited: Nitro does not await plugins, and the start logs its own
  // problems instead of throwing.
  void startNotifications();
  onExportQueueStart("notifications-digest", startDigestSchedule);
  nitroApp.hooks.hook("close", async () => {
    await stopNotifications();
  });
});
