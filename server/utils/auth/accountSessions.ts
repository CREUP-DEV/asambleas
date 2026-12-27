import { and, eq } from "drizzle-orm";
import { AUDIT_ACTIONS } from "~~/shared/constants/activity";
import { GOOGLE_PROVIDER_ID } from "~~/shared/constants/security";
import { db } from "../../db";
import { accounts, users } from "../../db/schema";
import { recordAudit } from "../domain/audit";
import { auth } from "./auth";

/**
 * Signs a Google account out everywhere, asked by the Intranet
 * (`POST /api/internal/sessions/revoke`). First the date that refuses, from
 * the next request on, any session a cookie cache still holds
 * (users.sessions_valid_from), with its `user.sessions_revoked` row; then
 * the sessions through better-auth, whose hook ends their impersonations and
 * writes each `auth.session_ended`. A failure in between leaves the account
 * signed out all the same. Returns whether the account has a user here.
 */
export async function closeSessionsByGoogleSub(
  googleSub: string,
): Promise<boolean> {
  const account = await db.query.accounts.findFirst({
    where: and(
      eq(accounts.providerId, GOOGLE_PROVIDER_ID),
      eq(accounts.accountId, googleSub),
    ),
    columns: { userId: true },
  });
  if (!account) return false;
  const { userId } = account;

  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ sessionsValidFrom: new Date() })
      .where(eq(users.id, userId));
    await recordAudit(tx, {
      actor: null,
      source: "intranet",
      action: AUDIT_ACTIONS.USER_SESSIONS_REVOKED,
      targetType: "user",
      targetId: userId,
    });
  });
  const { internalAdapter } = await auth.$context;
  await internalAdapter.deleteUserSessions(userId);
  return true;
}
