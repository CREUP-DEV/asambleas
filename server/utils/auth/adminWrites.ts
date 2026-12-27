import { createError, type H3Event } from "h3";
import { and, asc, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { AUDIT_ACTIONS } from "~~/shared/constants/activity";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import {
  normalizePermissionKeys,
  unknownPermissionKeys,
} from "~~/shared/utils/schemas/permissions";
import { db } from "../../db";
import type { Tx } from "../../db/types";
import {
  members,
  permissions,
  rolePermissions,
  roles,
  userPermissions,
  users,
} from "../../db/schema";
import { fail } from "../core/http";
import { logError } from "../core/logger";
import { recordAudit } from "../domain/audit";
import { loadAdminUser, loadExtraPermissions } from "./adminUsers";
import { endImpersonations } from "./impersonation";
import {
  ADMIN_GRANT_MESSAGES,
  adminGrantViolation,
  getUserPermissions,
  invalidatePermissionCache,
  invalidateUserPermissionCache,
  touchesLeadershipRole,
  type AdminCaller,
} from "./rbac";

/*
 * The admin section's writes on accounts and roles (ARQ-12): a user's role,
 * the permissions granted to a user, the member an account acts for and the
 * permissions of a role, each in its own transaction with its audit row.
 * The routes check the caller's permission, read the id and the body, and
 * answer with what these return.
 */

/** 409 for an account without access, whose role never changes. */
export function targetRevokedError() {
  return createError({
    statusCode: 409,
    message: "La cuenta no tiene acceso a la plataforma: su rol no se cambia",
    data: { messageKey: "admin.users.errors.targetRevoked" },
  });
}

/**
 * 403 when the caller may not change this account's grants or member link
 * (adminGrantViolation, target `account`): a non-Admin's own account, or a
 * key it does not hold itself (`before`/`after`).
 */
export function assertAccountGrant(
  caller: AdminCaller,
  userId: string,
  input: { before?: string[]; after?: string[] } = {},
): void {
  const violation = adminGrantViolation({
    admin: caller.admin,
    callerPermissions: caller.permissions,
    ownTarget: userId === caller.user.id,
    target: "account",
    ...input,
  });
  if (violation) {
    throw createError({
      statusCode: 403,
      message: ADMIN_GRANT_MESSAGES[violation],
    });
  }
}

/**
 * 409 when `userId` is the last Admin who can sign in, for a change that
 * takes the role from it. The Admin accounts that can sign in are locked in
 * id order: two Admins leaving the role at once cannot both see the other
 * one still there. An Admin without access does not count.
 */
export async function assertAnotherAdmin(
  tx: Tx,
  adminRoleId: string,
  userId: string,
): Promise<void> {
  const admins = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.roleId, adminRoleId), isNull(users.accessRevokedAt)))
    .orderBy(asc(users.id))
    .for("no key update");
  if (admins.every((row) => row.id === userId)) {
    throw createError({
      statusCode: 409,
      message:
        "Tiene que quedar al menos un Admin: da antes el rol Admin a otra persona",
    });
  }
}

/**
 * Changes a user's role (user:manage_roles). Only an Admin gives or takes
 * the Admin role, and only an Admin changes its own role (403 otherwise,
 * adminGrantViolation); the last Admin who can sign in cannot leave the role
 * (409), so someone can always manage it. A non-Admin may not give or take,
 * through the role, a permission it does not hold itself (403).
 *
 * An account without access (users.access_revoked_at: the Intranet deleted
 * it) keeps Invitado: its role cannot change (409
 * `admin.users.errors.targetRevoked`). Access comes back only from the
 * Intranet, and a role given to it would count for nothing, or let the last
 * Admin who can sign in leave the role.
 *
 * Writes `role.assign` (before/after role) when the role changes. Giving or
 * taking the Admin role also ends, as `revoked`, the impersonations it
 * stops: an Admin who is no longer one, or a target who now is.
 */
export async function setUserRole(
  event: H3Event,
  caller: AdminCaller,
  userId: string,
  roleId: string,
): Promise<{ success: true; roleId: string; roleName: string }> {
  const { admin, permissions } = caller;

  const targetRole = await db.query.roles.findFirst({
    where: eq(roles.id, roleId),
    columns: { id: true, name: true },
  });

  if (!targetRole) {
    throw createError({ statusCode: 404, message: "Rol no encontrado" });
  }

  const targetUser = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { id: true, email: true, roleId: true, accessRevokedAt: true },
    with: { role: { columns: { name: true } } },
  });

  if (!targetUser) {
    throw createError({ statusCode: 404, message: "Usuario no encontrado" });
  }

  if (targetUser.accessRevokedAt) {
    throw targetRevokedError();
  }

  // Identity comes from the caller, never from the session.
  const self = targetUser.id === caller.user.id;
  if (!admin && self) {
    throw createError({
      statusCode: 403,
      message: ADMIN_GRANT_MESSAGES.own_user_role,
    });
  }

  if (
    !admin &&
    (targetRole.name === SYSTEM_ROLES.ADMIN ||
      targetUser.role?.name === SYSTEM_ROLES.ADMIN)
  ) {
    throw createError({
      statusCode: 403,
      message: "Solo un Admin puede dar o quitar el rol Admin",
    });
  }

  if (
    targetUser.roleId !== targetRole.id &&
    touchesLeadershipRole(admin, [targetRole.name, targetUser.role?.name])
  ) {
    throw createError({
      statusCode: 403,
      message: ADMIN_GRANT_MESSAGES.leadership,
    });
  }

  if (!admin && targetUser.roleId !== targetRole.id) {
    const violation = adminGrantViolation({
      admin,
      callerPermissions: permissions,
      ownTarget: false,
      target: "user_role",
      before: targetUser.roleId
        ? await getUserPermissions(targetUser.roleId)
        : [],
      after: await getUserPermissions(targetRole.id),
    });
    if (violation) {
      throw createError({
        statusCode: 403,
        message: ADMIN_GRANT_MESSAGES[violation],
      });
    }
  }

  const leavesAdmin =
    targetUser.role?.name === SYSTEM_ROLES.ADMIN &&
    targetRole.name !== SYSTEM_ROLES.ADMIN;
  const touchesAdmin =
    targetUser.roleId !== targetRole.id &&
    (targetUser.role?.name === SYSTEM_ROLES.ADMIN ||
      targetRole.name === SYSTEM_ROLES.ADMIN);

  await db.transaction(async (tx) => {
    if (leavesAdmin && targetUser.roleId) {
      await assertAnotherAdmin(tx, targetUser.roleId, userId);
    }
    // Only while the account has access: a revocation that committed since
    // the read above (it locks the row) leaves nothing to update.
    const updated = await tx
      .update(users)
      .set({ roleId })
      .where(and(eq(users.id, userId), isNull(users.accessRevokedAt)))
      .returning({ id: users.id });
    if (updated.length === 0) {
      throw targetRevokedError();
    }

    // No row when the role stays the same (recordAudit skips the no-op).
    await recordAudit(tx, {
      event,
      actor: caller,
      action: AUDIT_ACTIONS.ROLE_ASSIGN,
      targetType: "user",
      targetId: userId,
      before: {
        roleId: targetUser.roleId ?? null,
        roleName: targetUser.role?.name ?? null,
      },
      after: { roleId: targetRole.id, roleName: targetRole.name },
    });

    if (touchesAdmin) {
      // The lookup would also close them on the Admin's next request; closing
      // them here keeps the impersonations list right meanwhile. The rows
      // name the impersonating Admin, so the caller's IP stays out of them.
      await endImpersonations(tx, { userId }, "revoked", {
        ipAddress: null,
        userAgent: null,
      });
    }
  });

  return {
    success: true,
    roleId,
    roleName: targetRole.name,
  };
}

/**
 * Sets the permissions granted to one user on top of their role
 * (user_permissions), as the full set: keys left out are revoked, kept ones
 * keep who granted them. Role permissions are never subtracted. A non-Admin
 * may not add or remove a key it does not hold itself (403,
 * adminGrantViolation; its own account the route refuses first, with
 * assertAccountGrant). 422 for keys outside the catalog, 404 for an unknown
 * user. Writes `user.permissions_set` to the audit log when the set changes
 * and returns the row as GET /api/admin/users lists it.
 */
export async function setUserPermissions(
  event: H3Event,
  caller: AdminCaller,
  userId: string,
  requested: string[],
) {
  const unknown = unknownPermissionKeys(requested);
  if (unknown.length > 0) {
    fail(422, "Algún permiso indicado no existe", { unknown });
  }
  const keys = normalizePermissionKeys(requested);

  const target = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { id: true },
    with: { role: { columns: { name: true } } },
  });
  if (!target) {
    throw createError({ statusCode: 404, message: "Usuario no encontrado" });
  }
  if (touchesLeadershipRole(caller.admin, [target.role?.name])) {
    throw createError({
      statusCode: 403,
      message: ADMIN_GRANT_MESSAGES.leadership,
    });
  }

  const rows =
    keys.length > 0
      ? await db
          .select({ id: permissions.id, key: permissions.key })
          .from(permissions)
          .where(inArray(permissions.key, keys))
      : [];
  if (rows.length !== keys.length) {
    // The catalog knows these keys but the database does not: it was not
    // seeded after they were added (pnpm db:seed). Said to the developers
    // in the log; the admin gets plain words.
    const stored = new Set(rows.map((row) => row.key));
    logError(
      "admin.users.permissions",
      new Error("Permission keys missing from the permissions table"),
      { missing: keys.filter((key) => !stored.has(key)) },
      event,
    );
    throw createError({
      statusCode: 500,
      message: "No se han podido guardar los permisos. Avisa al equipo técnico",
    });
  }
  const permissionIds = rows.map((row) => row.id);
  // Identity comes from the caller, never from the session.
  const actorUserId = caller.user.id;

  await db.transaction(async (tx) => {
    // Serializes two admins editing the same user's grants.
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for("no key update");
    const before = (await loadExtraPermissions(tx, [userId])).get(userId) ?? [];
    assertAccountGrant(caller, userId, { before, after: keys });

    await tx
      .delete(userPermissions)
      .where(
        and(
          eq(userPermissions.userId, userId),
          permissionIds.length > 0
            ? notInArray(userPermissions.permissionId, permissionIds)
            : undefined,
        ),
      );
    if (permissionIds.length > 0) {
      await tx
        .insert(userPermissions)
        .values(
          permissionIds.map((permissionId) => ({
            userId,
            permissionId,
            grantedByUserId: actorUserId,
          })),
        )
        .onConflictDoNothing();
    }

    // Both sides in catalog order, so an unchanged set writes no row.
    await recordAudit(tx, {
      event,
      actor: caller,
      action: AUDIT_ACTIONS.USER_PERMISSIONS_SET,
      targetType: "user",
      targetId: userId,
      before: { permissions: normalizePermissionKeys(before) },
      after: { permissions: keys },
    });
  });

  invalidateUserPermissionCache(userId);

  const updated = await loadAdminUser(userId);
  if (!updated) {
    throw createError({ statusCode: 404, message: "Usuario no encontrado" });
  }
  return updated;
}

/**
 * Links an account to the member it acts for (users.memberId), or unlinks
 * it with null; the route has checked the caller may change this account
 * (assertAccountGrant). 404 for an unknown user or member, 422 for a
 * deactivated member. Writes `user.member_link` when the link changes.
 * Returns the row as the admin users list shows it.
 */
export async function setUserMember(
  event: H3Event,
  caller: AdminCaller,
  userId: string,
  memberId: string | null,
) {
  const target = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { id: true, memberId: true },
  });
  if (!target) {
    throw createError({ statusCode: 404, message: "Usuario no encontrado" });
  }
  if (memberId) {
    const member = await db.query.members.findFirst({
      where: eq(members.id, memberId),
      columns: { id: true, active: true },
    });
    if (!member) {
      throw createError({ statusCode: 404, message: "Miembro no encontrado" });
    }
    if (!member.active) {
      throw createError({
        statusCode: 422,
        message: "Ese miembro está desactivado",
      });
    }
  }

  if (target.memberId !== memberId) {
    await db.transaction(async (tx) => {
      await tx.update(users).set({ memberId }).where(eq(users.id, userId));
      await recordAudit(tx, {
        event,
        actor: caller,
        action: AUDIT_ACTIONS.USER_MEMBER_LINK,
        targetType: "user",
        targetId: userId,
        before: { memberId: target.memberId },
        after: { memberId },
      });
    });
  }

  const updated = await loadAdminUser(userId);
  if (!updated) {
    throw createError({ statusCode: 404, message: "Usuario no encontrado" });
  }
  return updated;
}

/**
 * Sets the permissions of a role (role:manage_permissions). Only an Admin
 * may touch the Admin role, which holds every permission anyway (403 for
 * anyone else, 400 for an Admin). A non-Admin may not take
 * user:manage_roles or role:manage_permissions away from the role it holds
 * (it would lock itself, and everyone with that role, out of the admin
 * section), nor add or remove a key it does not hold itself (403,
 * adminGrantViolation): otherwise it could raise its own access. 422 for
 * keys outside the catalog, as setUserPermissions.
 * Writes `permissions.set` (target the role) when the set changes.
 */
export async function setRolePermissions(
  event: H3Event,
  caller: AdminCaller,
  roleId: string,
  requested: string[],
): Promise<{ success: true; permissions: string[] }> {
  const unknown = unknownPermissionKeys(requested);
  if (unknown.length > 0) {
    fail(422, "Algún permiso indicado no existe", { unknown });
  }
  const permissionKeys = normalizePermissionKeys(requested);
  const { admin } = caller;
  const deny = (input: { before?: string[]; after?: string[] }) => {
    const violation = adminGrantViolation({
      admin,
      callerPermissions: caller.permissions,
      ownTarget: caller.user.role?.id === roleId,
      target: "role",
      ...input,
    });
    if (violation) {
      throw createError({
        statusCode: 403,
        message: ADMIN_GRANT_MESSAGES[violation],
      });
    }
  };

  const role = await db.query.roles.findFirst({
    where: eq(roles.id, roleId),
    columns: { id: true, name: true },
  });

  if (!role) {
    throw createError({ statusCode: 404, message: "Rol no encontrado" });
  }

  if (role.name === SYSTEM_ROLES.ADMIN) {
    throw createError(
      admin
        ? {
            statusCode: 400,
            message: "No se pueden modificar permisos del rol Admin",
          }
        : {
            statusCode: 403,
            message: "Solo un Admin puede cambiar los permisos del rol Admin",
          },
    );
  }
  if (touchesLeadershipRole(admin, [role.name])) {
    throw createError({
      statusCode: 403,
      message: ADMIN_GRANT_MESSAGES.leadership,
    });
  }
  deny({});

  const targetPermissions =
    permissionKeys.length > 0
      ? await db.query.permissions.findMany({
          where: inArray(permissions.key, permissionKeys),
          columns: { id: true, key: true },
        })
      : [];

  const targetPermissionIds = new Set(targetPermissions.map((p) => p.id));

  await db.transaction(async (tx) => {
    const previousPermissions = await tx.query.rolePermissions.findMany({
      where: eq(rolePermissions.roleId, roleId),
      with: { permission: { columns: { key: true } } },
    });
    const previousPermissionKeys = previousPermissions
      .map((rp) => rp.permission?.key)
      .filter((key): key is string => Boolean(key));
    deny({
      before: previousPermissionKeys,
      after: permissionKeys,
    });

    await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, roleId));

    if (targetPermissionIds.size > 0) {
      await tx.insert(rolePermissions).values(
        [...targetPermissionIds].map((permissionId) => ({
          roleId,
          permissionId,
        })),
      );
    }

    // Both sides in catalog order, so an unchanged set writes no row.
    await recordAudit(tx, {
      event,
      actor: caller,
      action: AUDIT_ACTIONS.PERMISSIONS_SET,
      targetType: "role",
      targetId: roleId,
      before: { permissions: normalizePermissionKeys(previousPermissionKeys) },
      after: {
        permissions: normalizePermissionKeys(permissionKeys),
      },
    });
  });

  invalidatePermissionCache(roleId);

  return {
    success: true,
    permissions: targetPermissions.map((p) => p.key),
  };
}
