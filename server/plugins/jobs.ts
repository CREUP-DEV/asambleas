import { logError, logInfo } from "../utils/core/logger";
import { setupDataRetentionSchedule } from "../utils/domain/dataRetention";
import { setupImageCleanupSchedule } from "../utils/domain/imageCleanup";
import { readDriveConfig } from "../utils/drive/config";
import {
  onDriveLiveMessage,
  startDriveSync,
  stopDriveKicks,
} from "../utils/drive/queue";
import { errorSummary } from "../utils/errors";
import { startUserAvatars } from "../utils/auth/avatars";
import {
  APP_JOBS_BOOT_ATTEMPTS,
  getAppJobs,
  onAppJobsStart,
  stopAppJobs,
} from "../utils/export/queue";
import { registerExportJobs } from "../utils/export/worker";
import { subscribeToAll } from "../utils/live/hub";
import { startIntranetSchedules } from "../utils/members/schedule";
import {
  startDigestSchedule,
  stopNotifications,
} from "../utils/notifications/runner";
import { forgetOnSeatingMessage } from "../utils/seating/imageNames";
import { startSeatingImages, stopSeatingImages } from "../utils/seating/images";
import { setupSeatingPhotoRetentionSchedule } from "../utils/seating/retention";

/**
 * Every job of the app, on its one pg-boss instance, "app jobs"
 * (server/utils/export/queue.ts, ARQ-41). This plugin only wires: the work
 * lives in each area's module. Each area registers a starter
 * (onAppJobsStart), which runs on the instance whoever starts it: the boot
 * start below, or a request after that one gave up. A starter that fails is
 * logged there and the others still run.
 *
 * It took the place of nine plugins (data-retention, drive-sync,
 * export-worker, image-cleanup, intranet-schedules, the digest of
 * notifications, seating-images, seating-photo-retention, user-avatars),
 * and keeps their order: Nitro ran them by file name, so the starters run
 * and the `close` hooks fire in that same order. Do not reorder.
 *
 * At shutdown (`close`, in order): the Drive kicks stop and a copy running is
 * told to stop before its next write, the instance stops (stopAppJobs, which
 * waits for the jobs running within Nitro's time for these hooks and hands
 * back the ones that do not end), the email sender and the
 * summaries' worker stop (stopNotifications), then the seating images'
 * timers. The email sender itself starts in server/plugins/notifications.ts,
 * after the live hub, as it always did.
 */
export default defineNitroPlugin((nitroApp) => {
  // No DATABASE_URL guard (ARQ-44): this plugin reaches server/db, which
  // throws at boot without it (requireDatabaseUrl), so a guard never ran.

  // The daily retention of personal data (domain/dataRetention.ts): IPs and
  // user agents, expired sessions and verifications, old exports, reading
  // rows, email log and processed outbox.
  onAppJobsStart("data-retention", setupDataRetentionSchedule);

  // The copy of the documentation in Google Drive (utils/drive/*): its
  // queues and workers, and the live hub's changes, which queue a sync of
  // the assembly they touch. Without the Drive configuration the queues
  // exist but nothing runs (startDriveSync).
  onAppJobsStart("drive-sync", async (boss) => {
    try {
      await startDriveSync(boss);
    } catch (error) {
      logError("drive.queue", errorSummary(error), { action: "start" });
    }
  });
  if (readDriveConfig()) {
    const unsubscribeDrive = subscribeToAll(onDriveLiveMessage);
    nitroApp.hooks.hook("close", () => {
      unsubscribeDrive();
      stopDriveKicks();
    });
  }

  // The exports: a document's PDF, the package, the pages of a text
  // (export/worker.ts).
  onAppJobsStart("export-worker", registerExportJobs);
  nitroApp.hooks.hook("close", async () => {
    await stopAppJobs();
  });
  // The boot start, not awaited (Nitro does not await plugins). After a host
  // reboot the database may come up later: APP_JOBS_BOOT_ATTEMPTS.
  void (async () => {
    try {
      await getAppJobs({ attempts: APP_JOBS_BOOT_ATTEMPTS });
      logInfo("export-worker.init", { message: "pg-boss worker started" });
    } catch (error) {
      logError("export-worker.init", error);
    }
  })();

  // The daily clean-up of document images nothing uses
  // (domain/imageCleanup.ts).
  onAppJobsStart("image-cleanup", setupImageCleanupSchedule);

  // The daily Intranet jobs (members/schedule.ts): the roster sync at 05:00
  // Madrid time, when NUXT_INTRANET_API_URL is configured and
  // NUXT_INTRANET_ROSTER_SYNC is not "false"; the access re-check at 05:30,
  // when an authenticated role lookup is configured.
  onAppJobsStart("intranet-schedules", startIntranetSchedules);

  // The daily email summaries (notifications/runner.ts). The close stops the
  // email sender too, which server/plugins/notifications.ts starts.
  onAppJobsStart("notifications-digest", startDigestSchedule);
  nitroApp.hooks.hook("close", async () => {
    await stopNotifications();
  });

  // The images of the seating view (seating/images.ts). A committed change
  // of a room forgets the image names GET .../seating/images/[file] keeps
  // for it (seating/imageNames.ts).
  onAppJobsStart("seating-images", startSeatingImages);
  const unsubscribeSeating = subscribeToAll(forgetOnSeatingMessage);
  nitroApp.hooks.hook("close", () => {
    unsubscribeSeating();
    stopSeatingImages();
  });

  // The daily retention of the room's attendee photos (seating/retention.ts).
  onAppJobsStart("seating-photo-retention", setupSeatingPhotoRetentionSchedule);

  // The accounts' photos (auth/avatars.ts): the `user-avatars` queue, its
  // worker, and once per boot the photos not stored yet.
  onAppJobsStart("user-avatars", async (boss) => {
    try {
      await startUserAvatars(boss);
    } catch (error) {
      // By name and SQLSTATE only, as every avatar error (avatars.ts).
      logError("auth.avatars", errorSummary(error), { action: "start" });
    }
  });
});
