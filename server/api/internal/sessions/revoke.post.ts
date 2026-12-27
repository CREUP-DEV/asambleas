import { defineEventHandler, setHeader } from "h3";
import { z } from "zod/v4";
import { GOOGLE_SUB_PATTERN } from "~~/shared/constants/security";
import { closeSessionsByGoogleSub } from "../../../utils/auth/accountSessions";
import { readBodyWith } from "../../../utils/core/http";
import { assertServiceToken } from "../../../utils/core/serviceToken";

const bodySchema = z.object({
  google_sub: z.string().regex(GOOGLE_SUB_PATTERN),
});

/**
 * Closes every session of a Google account (closeSessionsByGoogleSub).
 * Called by the Intranet, server to server, to sign someone out of every
 * CREUP app at once: no session and no CSRF, only SESSION_REVOKE_TOKEN
 * (assertServiceToken). The same contract in asambleas, web and recuento:
 * `{ google_sub }` in, `{ matched }` out, whether the account has a user here.
 */
export default defineEventHandler(async (event) => {
  assertServiceToken(event);
  setHeader(event, "cache-control", "no-store");
  const body = await readBodyWith(event, bodySchema);
  return { matched: await closeSessionsByGoogleSub(body.google_sub) };
});
