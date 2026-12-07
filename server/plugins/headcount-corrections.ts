import { logError } from "../utils/core/logger";
import { backfillUntrackedCorrections } from "../utils/domain/headcountUntracked";

/**
 * Once per boot, the headcounts the previous release corrected (while a
 * deploy applies the migrations, or after a rollback) are marked corrected
 * and untracked, as migration 0069 marked the older ones
 * (backfillUntrackedCorrections): with none, nothing is left to do.
 */
export default defineNitroPlugin(() => {
  if (!process.env.DATABASE_URL) return;
  // Not awaited: Nitro does not await plugins; problems are logged.
  void backfillUntrackedCorrections().catch((error) =>
    logError("headcounts.untracked_backfill", error),
  );
});
