import { logError } from "../utils/core/logger";
import { errorSummary } from "../utils/errors";
import { onExportQueueStart } from "../utils/export/queue";
import { subscribeToAll } from "../utils/live/hub";
import {
  onDriveLiveMessage,
  startDriveSync,
  stopDriveKicks,
} from "../utils/drive/queue";
import { readDriveConfig } from "../utils/drive/config";

/**
 * The copy of the documentation in Google Drive (server/utils/drive/*):
 * its queues and workers on the export queue's pg-boss instance, and the
 * live hub's changes, which queue a sync of the assembly they touch.
 * Without DATABASE_URL there is no pg-boss; without the Drive configuration
 * the queues exist but nothing runs (startDriveSync).
 */
export default defineNitroPlugin((nitroApp) => {
  if (!process.env.DATABASE_URL) return;
  onExportQueueStart("drive-sync", async (boss) => {
    try {
      await startDriveSync(boss);
    } catch (error) {
      logError("drive.queue", errorSummary(error), { action: "start" });
    }
  });
  if (!readDriveConfig()) return;
  const unsubscribe = subscribeToAll(onDriveLiveMessage);
  nitroApp.hooks.hook("close", () => {
    unsubscribe();
    stopDriveKicks();
  });
});
