import { defineEventHandler } from "h3";
import { readQueryWith } from "../../../utils/core/http";
import { db } from "../../../db";
import {
  ADMIN_USER_COLUMNS,
  ADMIN_USER_RELATIONS,
  adminUsersWhere,
  withExtraPermissions,
} from "../../../utils/auth/adminUsers";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import type { AdminUsersPageDto } from "~~/shared/types/api";
import {
  adminUsersQuerySchema,
  encodeAdminUsersCursor,
} from "~~/shared/utils/schemas/adminUsers";
import { requireAnyPermission } from "../../../utils/auth/rbac";

/**
 * The users, with their role, member and grants (user:manage_roles), by
 * name, a page of `limit` after `cursor` (keyset on name and id).
 * `?access=revoked` lists only the accounts that lost access to the
 * platform (users.access_revoked_at set) and `?access=extra` those with
 * permissions on top of their role; the default lists every account.
 * `?q=` searches the name, the email, the intranet initials and the member
 * the account acts for; `?role=` (a role's id) lists only who holds it.
 */
export default defineEventHandler(async (event): Promise<AdminUsersPageDto> => {
  await requireAnyPermission(event, [PERMISSION_KEYS.USER_MANAGE_ROLES]);

  const { cursor, limit, access, q, role } = readQueryWith(
    event,
    adminUsersQuerySchema,
    { message: "Paginación o filtro inválidos" },
  );

  const users = await db.query.users.findMany({
    columns: ADMIN_USER_COLUMNS,
    with: ADMIN_USER_RELATIONS,
    where: adminUsersWhere(access, q, role, cursor),
    orderBy: (u, { asc }) => [asc(u.name), asc(u.id)],
    limit: limit + 1,
  });

  const page = users.slice(0, limit);
  const last = page.at(-1);
  return {
    // Each row also carries `extraPermissions`: grants on top of the role.
    items: await withExtraPermissions(page),
    nextCursor:
      users.length > limit && last
        ? encodeAdminUsersCursor({ name: last.name, id: last.id })
        : null,
  };
});
