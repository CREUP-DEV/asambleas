import { setupDataRetentionSchedule } from "../utils/domain/dataRetention";
import { onExportQueueStart } from "../utils/export/queue";

/**
 * The daily retention of personal data (server/utils/domain/dataRetention.ts):
 * IPs and user agents, expired sessions and verifications, old exports,
 * reading rows, email log and processed outbox. On the export queue's
 * pg-boss instance, registered through its shared start
 * (onExportQueueStart): it comes up with the instance whoever starts it,
 * and a starter that fails is logged there. Without DATABASE_URL there is
 * no pg-boss (export-worker.ts already warns).
 */
export default defineNitroPlugin(() => {
  if (!process.env.DATABASE_URL) return;
  onExportQueueStart("data-retention", setupDataRetentionSchedule);
});
