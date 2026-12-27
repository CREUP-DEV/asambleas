import type { H3Event } from "h3";
import { and, asc, eq, exists, inArray, sql } from "drizzle-orm";
import { AUDIT_ACTIONS } from "~~/shared/constants/activity";
import {
  IDENTITY_CONFLICTS_MAX,
  RETIRED_EMAIL_SUFFIX,
  type IdentityResolution,
} from "~~/shared/constants/identity";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import { GOOGLE_PROVIDER_ID } from "~~/shared/constants/security";
import type { IdentityConflictDto } from "~~/shared/types/api";
import { db } from "../../db";
import type { Executor, Tx } from "../../db/types";
import {
  accounts,
  identityConflicts,
  roles,
  userPermissions,
  users,
} from "../../db/schema";
import { fail, notFound } from "../core/http";
import { recordAudit } from "../domain/audit";
import { loadExtraPermissions } from "./adminUsers";
import { assertAccountGrant, assertAnotherAdmin } from "./adminWrites";
import { endAccountSessions } from "./googleIdentity";
import {
  ADMIN_GRANT_MESSAGES,
  adminGrantViolation,
  getEffectivePermissions,
  invalidateUserPermissionCache,
  touchesLeadershipRole,
  type AdminCaller,
} from "./rbac";

/*
 * Settling the sign-ins refused by validateGoogleIdentity
 * (googleIdentity.ts), from Usuarios: the address of a user came with
 * another Google account, and only a person knows whether it is the same
 * office, whose account was created again, or somebody else.
 */

/**
 * Whether a conflict still stands: its user keeps the address and signs in
 * with another Google account. A user renamed meanwhile freed the address,
 * and the next sign-in of the new account goes on by itself.
 */
const stillOpen = and(
  sql`lower(${users.email}) = ${identityConflicts.email}`,
  sql`not exists (select 1 from ${accounts} own where own.user_id = ${identityConflicts.userId} and own.provider_id = ${GOOGLE_PROVIDER_ID} and own.account_id = ${identityConflicts.googleSub})`,
);

/** Which of these Google accounts already sign in as some user. */
async function linkedGoogleSubs(
  executor: Executor,
  subs: string[],
): Promise<Set<string>> {
  if (subs.length === 0) return new Set();
  const rows = await executor
    .select({ accountId: accounts.accountId })
    .from(accounts)
    .where(
      and(
        eq(accounts.providerId, GOOGLE_PROVIDER_ID),
        inArray(accounts.accountId, subs),
      ),
    );
  return new Set(rows.map((row) => row.accountId));
}

/** The open conflicts, oldest first (IdentityConflictDto), never a Google id. */
export async function listIdentityConflicts(): Promise<IdentityConflictDto[]> {
  const rows = await db
    .select({
      id: identityConflicts.id,
      email: identityConflicts.email,
      googleSub: identityConflicts.googleSub,
      createdAt: identityConflicts.createdAt,
      userId: users.id,
      userName: users.name,
      roleName: roles.name,
    })
    .from(identityConflicts)
    .innerJoin(users, eq(users.id, identityConflicts.userId))
    .leftJoin(roles, eq(roles.id, users.roleId))
    .where(stillOpen)
    .orderBy(asc(identityConflicts.createdAt), asc(identityConflicts.id))
    .limit(IDENTITY_CONFLICTS_MAX);
  const linked = await linkedGoogleSubs(
    db,
    rows.map((row) => row.googleSub),
  );
  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    createdAt: row.createdAt.toISOString(),
    user: { id: row.userId, name: row.userName, roleName: row.roleName },
    canRelink: !linked.has(row.googleSub),
  }));
}

/** The address of a user that gave its own up: unique, and nobody's. */
const retiredEmail = (userId: string) =>
  `retirado+${userId}${RETIRED_EMAIL_SUFFIX}`;

/**
 * 403 unless the caller may decide who a user is. Either answer hands over
 * or takes away everything the user can do, so it needs what giving or
 * taking its role and its own permissions does (setUserRole,
 * setUserPermissions): only an Admin decides about itself, an Admin, the
 * Secretaría or the Presidencia, and nobody about a permission it lacks.
 */
async function assertMayDecide(
  caller: AdminCaller,
  user: { id: string; role: { id: string; name: string } | null },
): Promise<void> {
  assertAccountGrant(caller, user.id);
  if (caller.admin) return;
  if (user.role?.name === SYSTEM_ROLES.ADMIN) {
    fail(403, "Solo un Admin puede decidir sobre la cuenta de un Admin");
  }
  if (touchesLeadershipRole(caller.admin, [user.role?.name])) {
    fail(403, ADMIN_GRANT_MESSAGES.leadership);
  }
  const violation = adminGrantViolation({
    admin: caller.admin,
    callerPermissions: caller.permissions,
    ownTarget: false,
    target: "user_role",
    before: await getEffectivePermissions(user),
    after: [],
  });
  if (violation) fail(403, ADMIN_GRANT_MESSAGES[violation]);
}

/** The user takes the new Google account and keeps everything else. */
async function relinkUser(
  tx: Tx,
  conflict: { userId: string; googleSub: string },
): Promise<Record<string, unknown>> {
  const linked = await linkedGoogleSubs(tx, [conflict.googleSub]);
  if (linked.has(conflict.googleSub)) {
    fail(409, "Esa cuenta de Google ya es la de otro usuario");
  }
  const [relinked] = await tx
    .update(accounts)
    .set({
      accountId: conflict.googleSub,
      // The tokens belong to the account that is gone.
      accessToken: null,
      refreshToken: null,
      idToken: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
    })
    .where(
      and(
        eq(accounts.userId, conflict.userId),
        eq(accounts.providerId, GOOGLE_PROVIDER_ID),
      ),
    )
    .returning({ id: accounts.id });
  if (!relinked) fail(409, "El usuario no tiene una cuenta de Google");
  return endAccountSessions(tx, conflict.userId);
}

/**
 * Settles a conflict (user:manage_roles; assertMayDecide), in one
 * transaction with its audit row. All but `dismissed` sign the user out
 * everywhere:
 * - `same_account`: the user's Google account becomes the new one
 *   (`user.identity_relinked`). 409 when that account already is another user;
 * - `other_account`: the user gives up the address, its role, its member and
 *   its own permissions (`user.identity_retired`), and its history stays
 *   under its name. It keeps its Google account: if that one was only
 *   renamed, it comes back as itself, with what the Intranet says then. 409
 *   when it is the last Admin who can sign in;
 * - `release_address`: the user gives up only the address
 *   (`user.identity_released`) and takes its new one at its next sign-in;
 * - `dismissed`: only the notice goes (`user.identity_dismissed`).
 * 404 when it is already settled.
 */
export async function resolveIdentityConflict(
  event: H3Event,
  caller: AdminCaller,
  id: string,
  resolution: IdentityResolution,
): Promise<{ success: true }> {
  const [found] = await db
    .select({
      userId: users.id,
      roleId: roles.id,
      roleName: roles.name,
    })
    .from(identityConflicts)
    .innerJoin(users, eq(users.id, identityConflicts.userId))
    .leftJoin(roles, eq(roles.id, users.roleId))
    .where(and(eq(identityConflicts.id, id), stillOpen));
  if (!found) notFound("Aviso no encontrado o ya resuelto");
  const { userId } = found;
  await assertMayDecide(caller, {
    id: userId,
    role:
      found.roleId !== null && found.roleName !== null
        ? { id: found.roleId, name: found.roleName }
        : null,
  });

  await db.transaction(async (tx) => {
    // The user first, as every other write on an account.
    const [user] = await tx
      .select({ roleId: users.roleId, memberId: users.memberId })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    const [conflict] = await tx
      .select({
        userId: identityConflicts.userId,
        googleSub: identityConflicts.googleSub,
      })
      .from(identityConflicts)
      .where(
        and(
          eq(identityConflicts.id, id),
          exists(
            tx
              .select({ id: users.id })
              .from(users)
              .where(and(eq(users.id, userId), stillOpen)),
          ),
        ),
      )
      .for("update");
    if (!user || !conflict) notFound("Aviso no encontrado o ya resuelto");
    // The caller was checked against this role.
    if (user.roleId !== found.roleId) {
      fail(409, "El rol de la cuenta acaba de cambiar");
    }

    const audit = {
      event,
      actor: caller,
      targetType: "user",
      targetId: userId,
    } as const;
    // Another attempt brings it back, so only this one goes.
    if (resolution === "dismissed") {
      await recordAudit(tx, {
        ...audit,
        action: AUDIT_ACTIONS.USER_IDENTITY_DISMISSED,
      });
      await tx.delete(identityConflicts).where(eq(identityConflicts.id, id));
      return;
    }
    // Any other answer settles who has the address, so every notice about
    // this user goes: an account created twice left one per attempt.
    await tx
      .delete(identityConflicts)
      .where(eq(identityConflicts.userId, userId));

    if (resolution === "same_account") {
      await recordAudit(tx, {
        ...audit,
        action: AUDIT_ACTIONS.USER_IDENTITY_RELINKED,
        after: await relinkUser(tx, conflict),
      });
      return;
    }
    if (resolution === "release_address") {
      await tx
        .update(users)
        .set({ email: retiredEmail(userId), emailVerified: false })
        .where(eq(users.id, userId));
      await recordAudit(tx, {
        ...audit,
        action: AUDIT_ACTIONS.USER_IDENTITY_RELEASED,
        after: await endAccountSessions(tx, userId),
      });
      return;
    }

    if (found.roleName === SYSTEM_ROLES.ADMIN && user.roleId) {
      await assertAnotherAdmin(tx, user.roleId, userId);
    }
    const extra = (await loadExtraPermissions(tx, [userId])).get(userId) ?? [];
    await tx.delete(userPermissions).where(eq(userPermissions.userId, userId));
    await tx
      .update(users)
      .set({
        email: retiredEmail(userId),
        emailVerified: false,
        roleId: null,
        memberId: null,
      })
      .where(eq(users.id, userId));
    const ended = await endAccountSessions(tx, userId);
    await recordAudit(tx, {
      ...audit,
      action: AUDIT_ACTIONS.USER_IDENTITY_RETIRED,
      before: {
        roleName: found.roleName,
        memberId: user.memberId,
        permissions: extra,
      },
      after: { roleName: null, memberId: null, permissions: [], ...ended },
    });
  });
  invalidateUserPermissionCache(userId);

  return { success: true };
}
