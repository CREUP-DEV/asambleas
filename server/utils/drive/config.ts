import { getOptionalConfigString } from "../../../shared/utils/config";

/**
 * How the platform writes to Google Drive: a dedicated creup.es account
 * that is a member of the shared drive, through an OAuth client of type
 * Internal and the refresh token its owner granted once
 * (scripts/drive-authorize.ts). Only the environment says it: a database
 * cloned from production never brings the copy along, and without every
 * value the copy is off (null), as email is without SMTP.
 */
export interface DriveConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** The shared drive the copy writes into; any other folder is refused. */
  sharedDriveId: string;
}

/** Only the word "false" pauses it, as the roster sync's switch. */
export function isDriveSyncSwitchOn(env: NodeJS.ProcessEnv): boolean {
  return env.NUXT_DRIVE_SYNC?.trim().toLowerCase() !== "false";
}

export function readDriveConfig(
  env: NodeJS.ProcessEnv = process.env,
): DriveConfig | null {
  if (!isDriveSyncSwitchOn(env)) return null;
  const clientId = getOptionalConfigString(env.NUXT_DRIVE_CLIENT_ID);
  const clientSecret = getOptionalConfigString(env.NUXT_DRIVE_CLIENT_SECRET);
  const refreshToken = getOptionalConfigString(env.NUXT_DRIVE_REFRESH_TOKEN);
  const sharedDriveId = getOptionalConfigString(env.NUXT_DRIVE_SHARED_DRIVE_ID);
  if (!clientId || !clientSecret || !refreshToken || !sharedDriveId) {
    return null;
  }
  return { clientId, clientSecret, refreshToken, sharedDriveId };
}
