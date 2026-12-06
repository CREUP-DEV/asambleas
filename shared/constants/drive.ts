/**
 * The codes a failed call to Google Drive ends in (DriveError on the server,
 * `lastError` and the 502's `data.code` on the client, which words each one
 * in the assembly's Drive panel). Never Google's own message.
 */
export const DRIVE_ERROR_CODES = [
  /** The refresh token or the client was refused (revoked, wrong secret). */
  "unauthorized",
  /** The account may not do it (not a member, or a viewer only). */
  "forbidden",
  "not_found",
  /** Still limited after the retries. */
  "rate_limited",
  /** Google answered 5xx, or nothing, after the retries. */
  "unavailable",
  /** Google refused the request as malformed. */
  "invalid",
  /** A folder the assembly is bound to is not in the configured shared drive. */
  "outside_drive",
  /** A folder the assembly is bound to is gone or in the trash. */
  "folder_missing",
] as const;
export type DriveErrorCode = (typeof DRIVE_ERROR_CODES)[number];

/**
 * What a failed sync records: a Drive code, `package` when the platform could
 * not render a piece the copy needs, or "error" for anything else.
 */
export type DriveFailureCode = DriveErrorCode | "package" | "error";

/** The copy fails for this long before «Avisos» tells the managers. */
export const DRIVE_FAILING_NOTICE_MS = 60 * 60 * 1000;

/** The type of that notice (MeWorkNewsDto.type), never an event's. */
export const DRIVE_FAILING_NOTICE_TYPE = "drive_sync_failing";

/** The id of the Drive panel in the assembly's settings, where the notice leads. */
export const DRIVE_SETTINGS_ANCHOR = "copia-drive";
