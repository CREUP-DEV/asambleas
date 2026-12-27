import { createHash, timingSafeEqual } from "node:crypto";
import { getRequestHeader, type H3Event } from "h3";
import { sessionRevokeToken } from "./env";
import { fail } from "./http";

const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * Lets through only the service that holds SESSION_REVOKE_TOKEN, sent as
 * `Authorization: Bearer <token>`. Digests are compared, so neither the time
 * nor the length tells anything about the token. 503 while the variable is
 * unset or too short, 401 for any other token. No page shows these errors.
 */
export function assertServiceToken(event: H3Event): void {
  const expected = sessionRevokeToken();
  if (!expected) fail(503, "Service token not configured");

  const header = getRequestHeader(event, "authorization") ?? "";
  const given = /^Bearer (.+)$/.exec(header)?.[1] ?? "";
  if (!timingSafeEqual(digest(given), digest(expected))) {
    fail(401, "Unauthorized");
  }
}
