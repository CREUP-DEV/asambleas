import {
  ConfigError,
  getOptionalConfigString,
  getOptionalConfigUrl,
  requireConfigPositiveInt,
  requireConfigString,
} from "../../../shared/utils/config";

/**
 * The one module of the server that reads the environment (ARQ-44; ESLint
 * refuses `process.env` anywhere else in server/, tests aside). Every
 * reader takes the environment as its last argument, `process.env` by
 * default, and reads it on every call: tests stub a variable
 * (`vi.stubEnv`) or pass their own, and a reader never keeps a value from
 * boot unless its caller does. It imports nothing of the app (no database,
 * no logger), so the modules that must load without a database
 * (export/queue.ts, live/hub.ts) can read DATABASE_URL here.
 *
 * Each reader says its variable's rule (blank, spaces, default, how it
 * fails); every switch goes through `readSwitch`. The boot check
 * (`bootConfigProblems`, server/plugins/00-config.ts) stops production
 * without NUXT_SITE_URL and warns once of what the readers take silently
 * (a switch set to a word they do not know). The table of every variable
 * (what reads it, build or run time, required, default, effect) is in
 * DEPLOYMENT.md, «Variables de entorno»; `pnpm verify` checks that
 * .env.example lists every variable read here (scripts/check-env-example.mjs).
 *
 * The NUXT_ prefix of some variables is historical: nothing reads them
 * through runtimeConfig, which the app does not use.
 */

type Env = NodeJS.ProcessEnv;

/** The variables listed, as they are (unset ones left out), for a child process. */
export function pickEnv(
  keys: readonly string[],
  env: Env = process.env,
): NodeJS.ProcessEnv {
  const picked: NodeJS.ProcessEnv = {};
  for (const key of keys) {
    const value = env[key];
    if (value !== undefined) picked[key] = value;
  }
  return picked;
}

// Runtime ---------------------------------------------------------------------

/** NODE_ENV is `production` (the built server; read on every call). */
export function isProduction(env: Env = process.env): boolean {
  return env.NODE_ENV === "production";
}

/**
 * NITRO_SHUTDOWN_DISABLED, Nitro's own switch, read as Nitro reads it (not
 * by `readSwitch`): any non-empty value, `false` too, means Nitro's
 * graceful shutdown is off (server/plugins/live.ts).
 */
export function nitroShutdownDisabled(env: Env = process.env): boolean {
  return Boolean(env.NITRO_SHUTDOWN_DISABLED);
}

/**
 * NITRO_SHUTDOWN_TIMEOUT in milliseconds, read as Nitro reads it (30 s when
 * unset, blank, 0 or not a number): how long it waits for the open
 * connections and, as long again, for the `close` hooks before it exits.
 */
export function nitroShutdownTimeoutMs(env: Env = process.env): number {
  return Number.parseInt(env.NITRO_SHUTDOWN_TIMEOUT || "", 10) || 30_000;
}

/**
 * The time zone of the database session and of the log timestamps: TZ
 * trimmed, `Europe/Madrid` when unset or blank.
 */
export function timeZone(env: Env = process.env): string {
  return env.TZ?.trim() || "Europe/Madrid";
}

// Switches --------------------------------------------------------------------

const SWITCH_WORDS: Readonly<Record<string, boolean>> = {
  true: true,
  "1": true,
  yes: true,
  on: true,
  false: false,
  "0": false,
  no: false,
  off: false,
};

/**
 * A switch's value as a word, or null when blank: true/1/yes/on or
 * false/0/no/off, trimmed and in any case; undefined for any other word.
 */
function switchWord(value: string | undefined): boolean | null | undefined {
  const word = value?.trim().toLowerCase();
  if (!word) return null;
  return SWITCH_WORDS[word];
}

/**
 * The one reader of the app's switches: true/1/yes/on and false/0/no/off,
 * trimmed and in any case. Unset, blank or any other word gives the
 * switch's default (`bootConfigProblems` warns of the other word once).
 */
export function readSwitch(
  value: string | undefined,
  defaultValue: boolean,
): boolean {
  return switchWord(value) ?? defaultValue;
}

/** The switches the app reads, by variable, with their defaults. */
const SWITCH_DEFAULTS = {
  NUXT_SMTP_SECURE: false,
  NUXT_DRIVE_SYNC: true,
  NUXT_INTRANET_ROSTER_SYNC: true,
} as const satisfies Record<string, boolean>;

// Database --------------------------------------------------------------------

/**
 * DATABASE_URL trimmed, or undefined when unset or blank: pg-boss, the live
 * hub, the live plugin and /api/health, which load without the database
 * module. server/db requires it (`requireDatabaseUrl`).
 */
export function databaseUrl(env: Env = process.env): string | undefined {
  return getOptionalConfigString(env.DATABASE_URL) ?? undefined;
}

/** DATABASE_URL trimmed; throws ConfigError when unset or blank (server/db). */
export function requireDatabaseUrl(env: Env = process.env): string {
  return requireConfigString(env.DATABASE_URL, "DATABASE_URL");
}

/**
 * DATABASE_MAX_CONNECTIONS: null when unset or blank (server/db then takes
 * its default); throws ConfigError when it is not a positive integer.
 */
export function databaseMaxConnections(env: Env = process.env): number | null {
  const rawValue = env.DATABASE_MAX_CONNECTIONS;
  if (
    rawValue === undefined ||
    rawValue === null ||
    String(rawValue).trim() === ""
  ) {
    return null;
  }
  return requireConfigPositiveInt(rawValue, "DATABASE_MAX_CONNECTIONS");
}

// Public origin and auth --------------------------------------------------------

/**
 * better-auth's base URL: NUXT_SITE_URL, or undefined when unset or blank
 * (outside production only: better-auth then takes it from the request).
 * Throws ConfigError when it is not a URL.
 */
export function authBaseUrl(env: Env = process.env): string | undefined {
  return getOptionalConfigUrl(env.NUXT_SITE_URL, "NUXT_SITE_URL") ?? undefined;
}

/**
 * The platform's public origin, for the links and the banner of the emails:
 * NUXT_SITE_URL without trailing slashes. Unset or blank, it is
 * `http://localhost:3000` outside production and a ConfigError in
 * production, which the boot check raises before the server listens.
 * Throws ConfigError on each call when it is not a URL.
 */
export function siteOrigin(env: Env = process.env): string {
  const url = getOptionalConfigUrl(env.NUXT_SITE_URL, "NUXT_SITE_URL");
  if (!url && isProduction(env)) {
    throw new ConfigError(
      "NUXT_SITE_URL",
      "is missing; with NODE_ENV=production it must be the platform's public origin (https://…)",
    );
  }
  return (url || "http://localhost:3000").replace(/\/+$/, "");
}

/** APP_SECRET trimmed, the secret better-auth is given; throws ConfigError when missing. */
export function appSecret(env: Env = process.env): string {
  return requireConfigString(env.APP_SECRET, "APP_SECRET");
}

/**
 * The key of the accounts' log references (emailFingerprint): APP_SECRET
 * trimmed, undefined when unset or blank.
 */
export function fingerprintSecret(env: Env = process.env): string | undefined {
  return getOptionalConfigString(env.APP_SECRET) ?? undefined;
}

/** The Google OAuth client, both trimmed; throws ConfigError on the first missing. */
export function googleClient(env: Env = process.env): {
  clientId: string;
  clientSecret: string;
} {
  return {
    clientId: requireConfigString(env.GOOGLE_CLIENT_ID, "GOOGLE_CLIENT_ID"),
    clientSecret: requireConfigString(
      env.GOOGLE_CLIENT_SECRET,
      "GOOGLE_CLIENT_SECRET",
    ),
  };
}

/** INITIAL_ADMIN_EMAIL trimmed and lowercased; empty when unset. */
export function initialAdminEmail(env: Env = process.env): string {
  return (env.INITIAL_ADMIN_EMAIL || "").trim().toLowerCase();
}

/** `openssl rand -base64 32` gives 44 characters; anything shorter is a mistake. */
const SESSION_REVOKE_TOKEN_MIN_LENGTH = 32;

/**
 * SESSION_REVOKE_TOKEN trimmed, the token the Intranet sends to
 * `POST /api/internal/sessions/revoke`; null when unset, blank or shorter
 * than 32 characters, which keeps that endpoint closed (503). A secret:
 * never log it.
 */
export function sessionRevokeToken(env: Env = process.env): string | null {
  const token = env.SESSION_REVOKE_TOKEN?.trim() ?? "";
  return token.length >= SESSION_REVOKE_TOKEN_MIN_LENGTH ? token : null;
}

// Storage -----------------------------------------------------------------------

/**
 * UPLOAD_STORAGE_DIR as it is, or null when unset or empty (getUploadDir
 * then takes `private/uploads/documents` under the working directory).
 */
export function uploadStorageDir(env: Env = process.env): string | null {
  return env.UPLOAD_STORAGE_DIR || null;
}

/**
 * EXPORT_STORAGE_DIR as it is, or null when unset or empty
 * (getExportStorageDir then takes `.data/exports`).
 */
export function exportStorageDir(env: Env = process.env): string | null {
  return env.EXPORT_STORAGE_DIR || null;
}

// Intranet ----------------------------------------------------------------------

/**
 * NUXT_INTRANET_API_URL trimmed, or undefined; members/intranet.ts decides
 * whether it is usable (getIntranetApiBaseUrl).
 */
export function intranetApiUrlSetting(
  env: Env = process.env,
): string | undefined {
  return env.NUXT_INTRANET_API_URL?.trim();
}

/** NUXT_ROLE_API_URL trimmed, or undefined (getRoleApiUrl). */
export function roleApiUrlSetting(env: Env = process.env): string | undefined {
  return env.NUXT_ROLE_API_URL?.trim();
}

/** NUXT_INTRANET_API_TOKEN trimmed, null when unset or blank. A secret: never log it. */
export function intranetApiToken(env: Env = process.env): string | null {
  return env.NUXT_INTRANET_API_TOKEN?.trim() || null;
}

/**
 * NUXT_INTRANET_ROSTER_SYNC, a switch (`readSwitch`), on by default: the
 * daily roster sync (members/schedule.ts), when the Intranet is configured.
 */
export function isRosterSyncSwitchOn(env: Env = process.env): boolean {
  return readSwitch(
    env.NUXT_INTRANET_ROSTER_SYNC,
    SWITCH_DEFAULTS.NUXT_INTRANET_ROSTER_SYNC,
  );
}

// Email -------------------------------------------------------------------------

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string | null;
  pass: string | null;
  fromEmail: string;
  fromName: string;
}

const DEFAULT_FROM_NAME = "CREUP Asambleas";

function text(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * The SMTP configuration (notifications/mailer.ts), or null while
 * NUXT_SMTP_HOST or NUXT_SMTP_FROM_EMAIL is missing. NUXT_SMTP_SECURE is a
 * switch (`readSwitch`), off by default; a port that is not a positive
 * integer takes 465 secure, 587 otherwise.
 */
export function readSmtpConfig(env: Env = process.env): SmtpConfig | null {
  const host = text(env.NUXT_SMTP_HOST);
  const fromEmail = text(env.NUXT_SMTP_FROM_EMAIL);
  if (!host || !fromEmail) return null;
  const secure = readSwitch(
    env.NUXT_SMTP_SECURE,
    SWITCH_DEFAULTS.NUXT_SMTP_SECURE,
  );
  const port = Number.parseInt(text(env.NUXT_SMTP_PORT) ?? "", 10);
  return {
    host,
    port: Number.isInteger(port) && port > 0 ? port : secure ? 465 : 587,
    secure,
    user: text(env.NUXT_SMTP_USER),
    pass: text(env.NUXT_SMTP_PASS),
    fromEmail,
    // A quote would break the From header.
    fromName: (text(env.NUXT_SMTP_FROM_NAME) ?? DEFAULT_FROM_NAME).replace(
      /["\r\n]/g,
      "",
    ),
  };
}

// Google Drive ------------------------------------------------------------------

/** What the Drive copy needs (drive/config.ts). */
export interface DriveConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** The shared drive the copy writes into; any other folder is refused. */
  sharedDriveId: string;
}

/** NUXT_DRIVE_SYNC, a switch (`readSwitch`), on by default: off pauses the copy. */
export function isDriveSyncSwitchOn(env: Env = process.env): boolean {
  return readSwitch(env.NUXT_DRIVE_SYNC, SWITCH_DEFAULTS.NUXT_DRIVE_SYNC);
}

/**
 * The Drive copy's configuration (drive/config.ts), or null when paused
 * (NUXT_DRIVE_SYNC) or any of the four values is missing or blank.
 */
export function readDriveConfig(env: Env = process.env): DriveConfig | null {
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

// Boot check --------------------------------------------------------------------

/**
 * Variables better-auth reads from the environment on its own, or that the
 * app once read as aliases (ARQ-44). The app sets better-auth's secret
 * (APP_SECRET) and, in production, its base URL (NUXT_SITE_URL), which
 * then win over BETTER_AUTH_SECRET and BETTER_AUTH_URL; BETTER_AUTH_SECRETS
 * would still replace the session secret and BETTER_AUTH_TRUSTED_ORIGINS
 * add trusted origins, so none of them belongs in the environment.
 */
const BETTER_AUTH_VARIABLES = [
  "BETTER_AUTH_URL",
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_SECRETS",
  "BETTER_AUTH_TRUSTED_ORIGINS",
] as const;

export interface BootConfigProblems {
  /** The switches set to a word `readSwitch` does not know, which take their default. */
  unknownSwitches: { variable: string; default: boolean }[];
  /** The BETTER_AUTH_* variables set (`BETTER_AUTH_VARIABLES`). */
  betterAuthVariables: string[];
}

/**
 * What the server checks once at boot (server/plugins/00-config.ts): throws
 * ConfigError when NUXT_SITE_URL is missing in production or is not a URL
 * (`siteOrigin`), and returns what it only warns of. Never the values: a
 * BETTER_AUTH_* may be a secret.
 */
export function bootConfigProblems(env: Env = process.env): BootConfigProblems {
  siteOrigin(env);
  const unknownSwitches = Object.entries(SWITCH_DEFAULTS)
    .filter(([variable]) => switchWord(env[variable]) === undefined)
    .map(([variable, defaultValue]) => ({ variable, default: defaultValue }));
  const betterAuthVariables = BETTER_AUTH_VARIABLES.filter((variable) =>
    getOptionalConfigString(env[variable]),
  );
  return { unknownSwitches, betterAuthVariables };
}
