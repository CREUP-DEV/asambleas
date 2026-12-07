import { setupSeatingPhotoRetentionSchedule } from "../utils/seating/retention";
import { onExportQueueStart } from "../utils/export/queue";

/**
 * The daily retention of the room's attendee photos
 * (server/utils/seating/retention.ts), on the export queue's pg-boss
 * instance, registered through its shared start (onExportQueueStart): it
 * comes up with the instance whoever starts it, and a starter that fails is
 * logged there. Without DATABASE_URL there is no pg-boss (export-worker.ts
 * already warns).
 */
export default defineNitroPlugin(() => {
  if (!process.env.DATABASE_URL) return;
  onExportQueueStart(
    "seating-photo-retention",
    setupSeatingPhotoRetentionSchedule,
  );
});
