import { onExportQueueStart } from "../utils/export/queue";
import { startIntranetSchedules } from "../utils/members/schedule";

/**
 * The daily intranet jobs (server/utils/members/schedule.ts): on boot it
 * creates their pg-boss queues and schedules
 * - the roster sync at 05:00 Madrid time, when NUXT_INTRANET_API_URL is
 *   configured and NUXT_INTRANET_ROSTER_SYNC is not "false";
 * - the access re-check at 05:30, when an authenticated role lookup is
 *   configured (accounts the Intranet deleted lose access).
 * Both run on the export queue's pg-boss instance, the app's only one,
 * which comes up with it (onExportQueueStart) and stops with it
 * (export-worker.ts). Without DATABASE_URL there is no pg-boss
 * (export-worker.ts already warns).
 */
export default defineNitroPlugin(() => {
  if (!process.env.DATABASE_URL) return;
  onExportQueueStart("intranet-schedules", startIntranetSchedules);
});
