import { createError, defineEventHandler, getRouterParam } from "h3";
import { readBodyWith } from "../../../../utils/core/http";
import { eq } from "drizzle-orm";
import { db } from "../../../../db";
import { members, users } from "../../../../db/schema";
import { loadAdminUser } from "../../../../utils/auth/adminUsers";
import { recordAudit } from "../../../../utils/domain/audit";
import { AUDIT_ACTIONS } from "~~/shared/constants/activity";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import {
  ADMIN_GRANT_MESSAGES,
  adminGrantViolation,
  requireAnyPermission,
} from "../../../../utils/auth/rbac";
import { validateAuthId } from "../../../../utils/validation";
import { userMemberLinkBodySchema } from "~~/shared/utils/schemas/member";

/**
 * Links an account to the member it acts for (users.memberId), or unlinks it
 * with null. Role sync links Asociado, Sectorial and CEA accounts by their
 * intranet initials; this covers accounts without initials and CEA accounts
 * whose initials are the person's rather than the area's. A CEA account
 * keeps a manual link until its intranet initials change; an Asociado or
 * Sectorial account with initials is linked by them again at its next
 * sign-in (docs/api.md, "Linking accounts to members"), except while a
 * synced role an administrator gave by hand in place of another synced
 * role is kept because its intranet type has not changed since the
 * previous sync (keepsHandRole in server/utils/auth/roleSync.ts): its link
 * then stays as set here. Needs
 * user:manage_roles; only an Admin changes the member of its own account
 * (403 otherwise), since acting for a member is acting with its rights.
 * Writes `user.member_link` when the link changes. Returns the row as the
 * admin users list shows it.
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAnyPermission(event, [
    PERMISSION_KEYS.USER_MANAGE_ROLES,
  ]);
  const userId = validateAuthId(getRouterParam(event, "id"));
  const violation = adminGrantViolation({
    admin: caller.admin,
    callerPermissions: [],
    ownTarget: userId === caller.user.id,
    target: "account",
  });
  if (violation) {
    throw createError({
      statusCode: 403,
      message: ADMIN_GRANT_MESSAGES[violation],
    });
  }

  const { memberId } = await readBodyWith(event, userMemberLinkBodySchema, {
    message: "Miembro no válido",
  });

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
});
