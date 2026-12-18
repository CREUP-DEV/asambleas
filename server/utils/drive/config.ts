/**
 * How the platform writes to Google Drive: a dedicated creup.es account
 * that is a member of the shared drive, through an OAuth client of type
 * Internal and the refresh token its owner granted once
 * (scripts/drive-authorize.ts). Only the environment says it: a database
 * cloned from production never brings the copy along, and without every
 * value the copy is off (null), as email is without SMTP.
 *
 * The readers live in server/utils/core/env.ts, the server's one reader of
 * the environment (ARQ-44); this module keeps the names the Drive code (and
 * its tests' mocks) import.
 */
export {
  isDriveSyncSwitchOn,
  readDriveConfig,
  type DriveConfig,
} from "../core/env";
