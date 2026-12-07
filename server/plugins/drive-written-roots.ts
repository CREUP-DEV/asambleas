import { logError } from "../utils/core/logger";
import { backfillDriveWrittenRoots } from "../utils/drive/service";

/**
 * Once per boot, the bindings the previous release synced first (while a
 * deploy applies the migrations, or after a rollback) get the record that
 * their copy wrote into the folder, as migration 0071 gave the older ones
 * (backfillDriveWrittenRoots): with none, nothing is left to do.
 */
export default defineNitroPlugin(() => {
  if (!process.env.DATABASE_URL) return;
  // Not awaited: Nitro does not await plugins; problems are logged.
  void backfillDriveWrittenRoots().catch((error) =>
    logError("drive.written_backfill", error),
  );
});
