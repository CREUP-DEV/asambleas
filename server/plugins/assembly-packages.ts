import { subscribeToAll } from "../utils/live/hub";
import {
  onPackageLiveMessage,
  stopPackagePrebuilds,
} from "../utils/export/package/service";

/**
 * Keeps the documentation packages (server/utils/export/package) in step
 * with their assemblies: every committed change that may touch what a
 * package shows drops its cached plan and, after a quiet spell, builds the
 * Spanish packages of a convened assembly ahead of anyone asking, so the
 * room downloads a ready ZIP, and once when a session closes (prebuildsIn);
 * never during a session, when they are built on demand. Only the pieces
 * that changed are rendered again.
 */
export default defineNitroPlugin((nitroApp) => {
  // No DATABASE_URL guard (ARQ-44): this plugin reaches server/db, which
  // throws at boot without it (requireDatabaseUrl), so a guard never ran.
  const unsubscribe = subscribeToAll(onPackageLiveMessage);
  nitroApp.hooks.hook("close", () => {
    unsubscribe();
    stopPackagePrebuilds();
  });
});
