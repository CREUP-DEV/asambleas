import { createHmac } from "node:crypto";
import { z } from "zod/v4";
import { GOOGLE_SUB_PATTERN } from "~~/shared/constants/security";
import { intranetIdSchema } from "~~/shared/utils/schemas/member";
import {
  fingerprintSecret,
  intranetApiToken,
  intranetApiUrlSetting,
  isProduction,
  roleApiUrlSetting,
} from "../core/env";
import { logError, logWarn } from "../core/logger";
import {
  intranetRosterResponseSchema,
  type IntranetRosterEntry,
  type RosterListKind,
} from "./roster";

/**
 * Client for the CREUP intranet API (docs/intranet.md, section 3; the
 * private group is `/api/asambleas/v1`):
 * - `GET {base}/usuarios/asociados`, `.../sectoriales`, `.../cea` (one
 *   account per place in the CEA) and `.../cas` (the Coordinación del CAS,
 *   under the committee's name) return `{ data: [...], generated_at }`;
 * - `POST {base}/user/role` returns `{ id, role, name, initials, university,
 *   university_acronym }`
 *   for an email, or 404 `{"error":"not_found"}` when the intranet has no
 *   such account (lookupIntranetRole).
 * Every request goes through intranetFetch: `Accept`, the API token when one
 * is configured (intranetAuthHeaders) and INTRANET_TIMEOUT_MS. In production only `https:` URLs are
 * used, or `http:` toward an internal host with no dot (isIntranetUrlAllowed).
 */

export const INTRANET_TIMEOUT_MS = 10_000;

const ROSTER_PATHS: Record<RosterListKind, string> = {
  asociado: "usuarios/asociados",
  sectorial: "usuarios/sectoriales",
  executive: "usuarios/cea",
  other: "usuarios/cas",
};

// Configuration ---------------------------------------------------------------

type IntranetUrlVariable = "NUXT_INTRANET_API_URL" | "NUXT_ROLE_API_URL";

/** Each variable trimmed, or undefined (server/utils/core/env.ts). */
const INTRANET_URL_SETTINGS: Record<
  IntranetUrlVariable,
  () => string | undefined
> = {
  NUXT_INTRANET_API_URL: () => intranetApiUrlSetting(),
  NUXT_ROLE_API_URL: () => roleApiUrlSetting(),
};

/** Configuration problems already logged: each one is logged once per process. */
const loggedConfigProblems = new Set<string>();

function logConfigProblemOnce(
  level: "warn" | "error",
  variable: IntranetUrlVariable,
  reason: string,
): void {
  const key = `${variable}\n${reason}`;
  if (loggedConfigProblems.has(key)) return;
  loggedConfigProblems.add(key);
  if (level === "error") logError("intranet.config", reason, { variable });
  else logWarn("intranet.config", { variable, reason });
}

/** Lets tests see the once-only configuration logs again. */
export function resetIntranetConfigLogForTests(): void {
  loggedConfigProblems.clear();
}

/**
 * A host reachable only inside the Docker network: one label with no dot,
 * such as the service name `intranet` (docs/intranet.md, section 1). An IP address
 * never counts: IPv4 has dots and IPv6 literals come in brackets.
 */
function isInternalServiceHost(hostname: string): boolean {
  return (
    hostname !== "" && !hostname.includes(".") && !hostname.startsWith("[")
  );
}

/**
 * Whether the platform may send the intranet token to this URL: `https:`
 * always; `http:` outside production, or toward an internal host with no
 * dot (`http://intranet`). Anything else is never allowed. `production`
 * defaults to NODE_ENV, read on every call.
 */
export function isIntranetUrlAllowed(
  url: URL,
  production: boolean = isProduction(),
): boolean {
  if (url.protocol === "https:") return true;
  if (url.protocol !== "http:") return false;
  return !production || isInternalServiceHost(url.hostname);
}

/**
 * The URL in one of the intranet variables, or null when it is unset, blank
 * or not usable (invalid, another scheme, or `http:` to a public host in
 * production): it then counts as unconfigured and the problem is logged
 * once.
 */
function readIntranetUrl(variable: IntranetUrlVariable): URL | null {
  const raw = INTRANET_URL_SETTINGS[variable]();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    logConfigProblemOnce("warn", variable, "not a valid URL");
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    logConfigProblemOnce("warn", variable, "only https: or http: URLs");
    return null;
  }
  if (!isIntranetUrlAllowed(url)) {
    logConfigProblemOnce(
      "error",
      variable,
      "http: is not allowed in production (the token would travel in clear); use https: or an internal host without dots such as http://intranet",
    );
    return null;
  }
  return url;
}

/**
 * `NUXT_INTRANET_API_URL` without trailing slashes, or null when unset or
 * not usable (see readIntranetUrl).
 */
export function getIntranetApiBaseUrl(): string | null {
  const url = readIntranetUrl("NUXT_INTRANET_API_URL");
  return url ? url.toString().replace(/\/+$/, "") : null;
}

/**
 * The role lookup URL: `NUXT_ROLE_API_URL` when set and usable; otherwise
 * `{NUXT_INTRANET_API_URL}/user/role`; null when neither is usable.
 */
export function getRoleApiUrl(): string | null {
  const explicit = readIntranetUrl("NUXT_ROLE_API_URL");
  if (explicit) return explicit.toString();
  const base = getIntranetApiBaseUrl();
  return base ? intranetUrl(base, "user/role") : null;
}

function intranetToken(): string | null {
  return intranetApiToken();
}

/**
 * Headers every intranet request carries: `Authorization: Bearer <token>`
 * when `NUXT_INTRANET_API_TOKEN` is set (blank counts as unset). The token
 * is a secret: never log these headers.
 */
export function intranetAuthHeaders(): Record<string, string> {
  const token = intranetToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * Whether intranet requests are authenticated (`NUXT_INTRANET_API_TOKEN`
 * set). Only an authenticated lookup can say an account does not exist.
 */
export function isIntranetAuthenticated(): boolean {
  return intranetToken() !== null;
}

/**
 * Whether the role lookup sends the token, and so can tell that an account
 * does not exist: a token is set and the lookup goes to the intranet the
 * token is for, the origin of NUXT_INTRANET_API_URL (or there is no base,
 * and NUXT_ROLE_API_URL is the only intranet configured). A NUXT_ROLE_API_URL
 * on another origin (a leftover such as an example host) never receives the
 * token: the lookup is then
 * unauthenticated, nobody loses access, and the mismatch is logged once.
 */
export function isRoleLookupAuthenticated(
  roleUrl: string | null = getRoleApiUrl(),
): boolean {
  if (!roleUrl || !isIntranetAuthenticated()) return false;
  const base = getIntranetApiBaseUrl();
  if (!base) return true;
  if (new URL(roleUrl).origin === new URL(base).origin) return true;
  logConfigProblemOnce(
    "error",
    "NUXT_ROLE_API_URL",
    "not on the origin of NUXT_INTRANET_API_URL: the role lookup does not send the token, so no account loses access; leave NUXT_ROLE_API_URL unset",
  );
  return false;
}

/** Joins the base URL and a path, tolerating slashes on either side. */
export function intranetUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

/** What an Intranet request asks for, besides its URL (intranetFetch). */
export interface IntranetRequest {
  /** The `Accept` header. */
  accept: "application/json" | "image/*";
  /**
   * A JSON body: the request is then a `POST` with
   * `Content-Type: application/json`. Without it, a `GET`.
   */
  json?: unknown;
  /** Whether to send the token (intranetAuthHeaders). Default true. */
  authenticated?: boolean;
  /** `manual` never follows a redirect. Default: fetch's own (`follow`). */
  redirect?: RequestInit["redirect"];
}

/**
 * The one way to call the Intranet: `Accept`, then `Content-Type` when
 * there is a JSON body, then the token (unless `authenticated` is false),
 * within INTRANET_TIMEOUT_MS. Rejects as fetch does (network error, timeout);
 * each caller keeps its own way of failing and reads the answer itself.
 */
export function intranetFetch(
  url: string,
  request: IntranetRequest,
): Promise<Response> {
  const { accept, json, authenticated = true, redirect } = request;
  const post = json !== undefined;
  return fetch(url, {
    ...(post ? { method: "POST" } : {}),
    headers: {
      Accept: accept,
      ...(post ? { "Content-Type": "application/json" } : {}),
      // The intranet API token, when configured (never logged).
      ...(authenticated ? intranetAuthHeaders() : {}),
    },
    ...(post ? { body: JSON.stringify(json) } : {}),
    ...(redirect ? { redirect } : {}),
    signal: AbortSignal.timeout(INTRANET_TIMEOUT_MS),
  });
}

// Log correlation -------------------------------------------------------------

/** Hex characters of the HMAC kept as the account reference. */
const ACCOUNT_REF_LENGTH = 12;

/**
 * A reference to correlate the log lines of one account without writing its
 * email: the first 12 hex characters of HMAC-SHA256 over the trimmed,
 * lowercased email, keyed with `APP_SECRET`, the secret better-auth is
 * given. Log it under the key
 * `accountRef`: the logger redacts every key named like `email`. Null when
 * no secret is set, since a plain hash of an email can be reversed with a
 * list of addresses.
 */
export function emailFingerprint(email: string): string | null {
  const secret = fingerprintSecret();
  if (!secret) return null;
  return createHmac("sha256", secret)
    .update(email.trim().toLowerCase())
    .digest("hex")
    .slice(0, ACCOUNT_REF_LENGTH);
}

// Role lookup -----------------------------------------------------------------

// The intranet serializes nullable columns: an account without initials or
// university answers with null, which must not discard the whole lookup.
const nullableText = z
  .string()
  .nullish()
  .transform((value) => value?.trim() || null);

/** Longest university acronym stored (UPV/EHU is 7). */
export const UNIVERSITY_ACRONYM_MAX_LENGTH = 20;

const universityAcronymText = nullableText.transform((value) =>
  value !== null && value.length <= UNIVERSITY_ACRONYM_MAX_LENGTH
    ? value
    : null,
);

/**
 * The 200 answer of the role lookup. `id` is the intranet `users.id`; the
 * Intranet always sends it, but a missing or null `id` is read as null so an
 * older answer never breaks sign-in. Any other key is ignored; a field of the
 * wrong type invalidates the answer.
 */
export const intranetRoleResponseSchema = z.object({
  id: intranetIdSchema.nullish().transform((value) => value ?? null),
  role: z.string().trim().min(1),
  name: nullableText,
  initials: nullableText,
  university: nullableText,
  /**
   * The university's acronym (UGR, UVa), not the account's initials. Newer
   * than the rest: an answer without it reads null. One longer than any
   * acronym reads null too, rather than refusing the sign-in.
   */
  university_acronym: universityAcronymText,
});

/** An account as the intranet describes it. `role` is its `users.type`, compared literally. */
export type IntranetAccount = z.output<typeof intranetRoleResponseSchema>;

/** The exact body of the private group's 404 for an unknown account. */
const notFoundBodySchema = z.strictObject({ error: z.literal("not_found") });

/** The exact body of the 409 for an address of another Google account. */
const conflictBodySchema = z.strictObject({
  error: z.literal("identity_conflict"),
});

/** Why a role lookup failed, for logs. */
export type IntranetLookupFailure =
  | "network"
  | "timeout"
  | "status"
  | "invalid_json"
  | "invalid_payload";

/**
 * How a role lookup went:
 * - `ok`: the intranet knows the account;
 * - `notFound`: the intranet has no such account (or it has no type). Only
 *   an authenticated lookup (isRoleLookupAuthenticated) that answered 404 with
 *   exactly `{"error":"not_found"}`, without a redirect, counts;
 * - `conflict`: the intranet has the address, but for another Google account
 *   (409 with exactly `{"error":"identity_conflict"}`, under the same
 *   conditions). It says nothing about this account: nobody gains or loses
 *   anything, and the Intranet is where it is settled;
 * - `failed`: anything else (network error, timeout, any other status, any
 *   other 404 such as an unauthenticated one or a missing route, including
 *   the removed public `{"error":"Usuario no encontrado"}`, invalid JSON or
 *   payload). It says
 *   nothing about the account;
 * - `unconfigured`: no usable role lookup URL (getRoleApiUrl).
 */
export type IntranetRoleLookup =
  | { outcome: "ok"; account: IntranetAccount }
  | { outcome: "notFound" }
  | { outcome: "conflict" }
  | {
      outcome: "failed";
      reason: IntranetLookupFailure;
      /** The HTTP status, or null when no answer arrived. */
      status: number | null;
    }
  | { outcome: "unconfigured" };

const INVALID_JSON = Symbol("invalid JSON");

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return INVALID_JSON;
  }
}

/** Who a lookup asks for. */
export interface IntranetIdentity {
  email: string;
  /**
   * Google's id of the account (`sub`), or null when unknown. The intranet
   * looks by it first, so a renamed account is still found.
   */
  googleSub: string | null;
}

/**
 * Asks the intranet who an account is: `POST` to getRoleApiUrl with
 * `{"email", "google_id"}` (`google_id` only when known), `Accept` and `Content-Type: application/json` and the token
 * when it is for that URL (isRoleLookupAuthenticated), within
 * INTRANET_TIMEOUT_MS. Never throws. A failure is
 * logged here (scope `intranet.role`, with the `accountRef` of the email
 * and never the email itself); `ok`, `notFound`, `conflict` and
 * `unconfigured` are left to the caller to log.
 */
export async function lookupIntranetRole({
  email,
  googleSub,
}: IntranetIdentity): Promise<IntranetRoleLookup> {
  const url = getRoleApiUrl();
  if (!url) return { outcome: "unconfigured" };

  // The token only travels to the intranet it is for (isRoleLookupAuthenticated).
  const authenticated = isRoleLookupAuthenticated(url);
  const fail = (
    reason: IntranetLookupFailure,
    status: number | null,
    detail?: string,
  ): IntranetRoleLookup => {
    logWarn("intranet.role", {
      reason,
      status,
      accountRef: emailFingerprint(email),
      ...(detail ? { detail } : {}),
    });
    return { outcome: "failed", reason, status };
  };

  let response: Response;
  try {
    response = await intranetFetch(url, {
      accept: "application/json",
      json: {
        email,
        ...(googleSub && GOOGLE_SUB_PATTERN.test(googleSub)
          ? { google_id: googleSub }
          : {}),
      },
      authenticated,
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "unknown";
    return fail(
      name === "TimeoutError" || name === "AbortError" ? "timeout" : "network",
      null,
      name,
    );
  }

  if (!response.ok) {
    const body = await readJson(response);
    if (authenticated && !response.redirected) {
      if (
        response.status === 404 &&
        notFoundBodySchema.safeParse(body).success
      ) {
        return { outcome: "notFound" };
      }
      if (
        response.status === 409 &&
        conflictBodySchema.safeParse(body).success
      ) {
        return { outcome: "conflict" };
      }
    }
    return fail("status", response.status);
  }

  const payload = await readJson(response);
  if (payload === INVALID_JSON) return fail("invalid_json", response.status);
  const parsed = intranetRoleResponseSchema.safeParse(payload);
  if (!parsed.success) return fail("invalid_payload", response.status);
  return { outcome: "ok", account: parsed.data };
}

// Roster ----------------------------------------------------------------------

export class IntranetUnavailableError extends Error {
  constructor(
    public readonly path: string,
    reason: string,
  ) {
    super(`Intranet request to ${path} failed: ${reason}`);
    this.name = "IntranetUnavailableError";
  }
}

/** Fetches one roster list. Throws IntranetUnavailableError on any failure. */
export async function fetchIntranetRoster(
  base: string,
  kind: RosterListKind,
): Promise<IntranetRosterEntry[]> {
  const path = ROSTER_PATHS[kind];
  let response: Response;
  try {
    response = await intranetFetch(intranetUrl(base, path), {
      accept: "application/json",
    });
  } catch (error) {
    throw new IntranetUnavailableError(
      path,
      error instanceof Error ? error.name : "network",
    );
  }
  if (!response.ok) {
    throw new IntranetUnavailableError(path, `status ${response.status}`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new IntranetUnavailableError(path, "invalid JSON");
  }
  const parsed = intranetRosterResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new IntranetUnavailableError(path, "unexpected payload");
  }
  return parsed.data.data;
}
