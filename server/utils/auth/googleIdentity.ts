import type { BetterAuthOptions } from "better-auth";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { AUDIT_ACTIONS } from "~~/shared/constants/activity";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import {
  GOOGLE_PROVIDER_ID,
  GOOGLE_SUB_PATTERN,
} from "~~/shared/constants/security";
import { db } from "../../db";
import type { Tx } from "../../db/types";
import {
  accounts,
  identityConflicts,
  roles,
  sessions,
  users,
} from "../../db/schema";
import { initialAdminEmail } from "../core/env";
import { logWarn } from "../core/logger";
import { recordAudit } from "../domain/audit";
import { endImpersonations } from "./impersonation";

/*
 * Who signs in is the Google account, known by its `sub`, never by its
 * address: CREUP reuses addresses, and better-auth alone would let the new
 * account of an address in as the user that had it.
 */

type ValidateUserInfo = NonNullable<
  NonNullable<BetterAuthOptions["user"]>["validateUserInfo"]
>;

/**
 * Refusal codes of the identity check. They reach the login page as
 * `?error=<code>`, like SIGN_IN_ERROR_CODES (auth.ts), which includes them.
 */
export const IDENTITY_ERROR_CODES = {
  /** The address belongs here to a user of another Google account. */
  conflict: "identity_conflict",
  /** Google gave no usable identity: nothing can be decided. */
  unavailable: "sign_in_unavailable",
} as const;

/**
 * Closes every session of an account inside the caller's transaction, with
 * the impersonations of it and by it (`revoked`), and refuses at once the
 * ones a cookie cache still holds (users.sessions_valid_from).
 */
export async function endAccountSessions(
  tx: Tx,
  userId: string,
  now: Date = new Date(),
): Promise<{ sessionsEnded: number; impersonationsEnded: number }> {
  await tx
    .update(users)
    .set({ sessionsValidFrom: now })
    .where(eq(users.id, userId));
  const ended = await tx
    .delete(sessions)
    .where(eq(sessions.userId, userId))
    .returning({ id: sessions.id });
  // The rows name the impersonating Admin, so nobody else's IP goes in them.
  const closed = await endImpersonations(tx, { userId }, "revoked", {
    ipAddress: null,
    userAgent: null,
  });
  return { sessionsEnded: ended.length, impersonationsEnded: closed.length };
}

/**
 * Records a refused sign-in once per Google account that tries, and again
 * when it comes with another address: the row then shows that one.
 */
async function recordIdentityConflict(conflict: {
  userId: string;
  googleSub: string;
  email: string;
}): Promise<void> {
  logWarn("auth.identity", {
    reason: "the address belongs to another Google account",
    userId: conflict.userId,
  });
  await db.transaction(async (tx) => {
    const recorded = await tx
      .insert(identityConflicts)
      .values(conflict)
      .onConflictDoUpdate({
        target: [identityConflicts.userId, identityConflicts.googleSub],
        set: { email: conflict.email, createdAt: sql`now()` },
        setWhere: ne(identityConflicts.email, conflict.email),
      })
      .returning({ id: identityConflicts.id });
    if (recorded.length === 0) return;
    await recordAudit(tx, {
      actor: null,
      source: "auth",
      action: AUDIT_ACTIONS.USER_IDENTITY_CONFLICT,
      targetType: "user",
      targetId: conflict.userId,
    });
  });
}

/** Mail domains of personal Google accounts, which belong to no Workspace. */
const PERSONAL_GOOGLE_DOMAINS = ["gmail.com", "googlemail.com"];

/**
 * Whether INITIAL_ADMIN_EMAIL, come with another Google account, takes its
 * user back by itself: only while no other Admin can sign in to settle the
 * conflict, and never for a personal Google account opened with an address
 * that is not Gmail's (`hd` is the Workspace an account belongs to).
 */
async function mayRelinkInitialAdmin(
  userId: string,
  email: string,
  hostedDomain: unknown,
): Promise<boolean> {
  if (email !== initialAdminEmail()) return false;
  const inWorkspace = typeof hostedDomain === "string" && hostedDomain !== "";
  const domain = email.slice(email.lastIndexOf("@") + 1);
  if (!inWorkspace && !PERSONAL_GOOGLE_DOMAINS.includes(domain)) return false;

  const [otherAdmin] = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .innerJoin(
      accounts,
      and(
        eq(accounts.userId, users.id),
        eq(accounts.providerId, GOOGLE_PROVIDER_ID),
      ),
    )
    .where(
      and(
        eq(roles.name, SYSTEM_ROLES.ADMIN),
        isNull(users.accessRevokedAt),
        ne(users.id, userId),
      ),
    )
    .limit(1);
  return !otherAdmin;
}

/**
 * INITIAL_ADMIN_EMAIL deleted and created again in Google, with no other Admin
 * to settle the conflict (mayRelinkInitialAdmin): its old Google account is
 * let go here; better-auth joins the new one to the user next.
 * The user keeps the role it has now: this never gives Admin back.
 */
async function releaseGoogleAccount(
  userId: string,
  googleSub: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .delete(accounts)
      .where(
        and(
          eq(accounts.userId, userId),
          eq(accounts.providerId, GOOGLE_PROVIDER_ID),
          ne(accounts.accountId, googleSub),
        ),
      );
    const ended = await endAccountSessions(tx, userId);
    await recordAudit(tx, {
      actor: null,
      source: "auth",
      action: AUDIT_ACTIONS.USER_IDENTITY_RELINKED,
      targetType: "user",
      targetId: userId,
      after: ended,
    });
  });
  logWarn("auth.identity", { action: "initial admin relinked", userId });
}

/**
 * better-auth's `user.validateUserInfo`: runs before a Google account
 * creates, joins or returns to a user, with what Google says now, and
 * refuses (`identity_conflict`) an address that a user of another Google
 * account holds here. The conflict is kept for Usuarios, where someone says
 * whether it is the same account created again or somebody else
 * (identityConflicts.ts). A renamed account whose new address is free goes
 * on, and so does a user without a Google account.
 *
 * An address Google has not verified proves nothing and is refused.
 * better-auth refuses the sign-in too when this throws.
 */
export const validateGoogleIdentity: ValidateUserInfo = async ({
  user,
  source,
}) => {
  if (source.oauth?.providerId !== GOOGLE_PROVIDER_ID) return;

  const googleSub = source.oauth.profile?.sub;
  if (
    typeof googleSub !== "string" ||
    !GOOGLE_SUB_PATTERN.test(googleSub) ||
    !user.email ||
    user.emailVerified !== true
  ) {
    logWarn("auth.identity", {
      reason: "Google gave no id or no verified address",
      userId: user.id ?? null,
    });
    return { error: IDENTITY_ERROR_CODES.unavailable };
  }

  const email = user.email.trim().toLowerCase();
  const holder = await db.query.users.findFirst({
    where: sql`lower(${users.email}) = ${email}`,
    columns: { id: true },
    with: {
      accounts: {
        where: eq(accounts.providerId, GOOGLE_PROVIDER_ID),
        columns: { accountId: true },
      },
    },
  });

  if (holder) {
    const otherAccount = holder.accounts.some(
      (account) => account.accountId !== googleSub,
    );
    if (otherAccount || holder.id !== user.id) {
      const relink =
        source.action === "link-account" &&
        (await mayRelinkInitialAdmin(
          holder.id,
          email,
          source.oauth.profile?.hd,
        ));
      if (!relink) {
        await recordIdentityConflict({ userId: holder.id, googleSub, email });
        return { error: IDENTITY_ERROR_CODES.conflict };
      }
      await releaseGoogleAccount(holder.id, googleSub);
    }
  }

  // It gets in, so nothing is left to settle about this account. Nor about
  // its user: Google gives an address to one account at a time, so any other
  // account that tried with it no longer has it.
  await db
    .delete(identityConflicts)
    .where(
      or(
        eq(identityConflicts.googleSub, googleSub),
        user.id ? eq(identityConflicts.userId, user.id) : undefined,
      ),
    );
};
