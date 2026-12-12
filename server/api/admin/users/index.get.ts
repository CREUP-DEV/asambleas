import { defineEventHandler } from "h3";
import { readQueryWith } from "../../../utils/core/http";
import { db } from "../../../db";
import {
  ADMIN_USER_COLUMNS,
  ADMIN_USER_RELATIONS,
  adminUsersQuerySchema,
  adminUsersWhere,
  countReviewDue,
  loadReviewSince,
  withExtraPermissions,
} from "../../../utils/auth/adminUsers";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { requireAnyPermission } from "../../../utils/auth/rbac";

/**
 * The users, with their role, member and grants (user:manage_roles).
 * `?access=revoked` lists only the accounts that lost access to the
 * platform (users.access_revoked_at set), `?access=extra` those with
 * permissions on top of their role, and `?access=review` those due for
 * review after the last closed AGO (a Mesa role or extra permissions given
 * before it ended; SEG-9); the default lists every account. `review` says
 * how many are due and since which AGO (null before any AGO closed).
 * `?q=` searches the name, the email, the intranet initials and the member
 * the account acts for; `?role=` (a role's id) lists only who holds it.
 */
export default defineEventHandler(async (event) => {
  await requireAnyPermission(event, [PERMISSION_KEYS.USER_MANAGE_ROLES]);

  const parsed = readQueryWith(event, adminUsersQuerySchema, {
    message: "Paginación o filtro inválidos",
  });

  const { page, pageSize, access, q, role } = parsed;
  const offset = (page - 1) * pageSize;

  // The handover the review counts from, and how many accounts are due.
  const handover = await loadReviewSince();
  const reviewCount = handover ? await countReviewDue(handover.since) : 0;

  const users = await db.query.users.findMany({
    columns: ADMIN_USER_COLUMNS,
    with: ADMIN_USER_RELATIONS,
    where: adminUsersWhere(access, q, role, handover?.since ?? null),
    orderBy: (u, { asc }) => [asc(u.name)],
    limit: pageSize + 1,
    offset,
  });

  const hasNextPage = users.length > pageSize;
  // Each row also carries `extraPermissions`: grants on top of the role.
  const data = await withExtraPermissions(
    hasNextPage ? users.slice(0, pageSize) : users,
  );

  return {
    data,
    pagination: {
      page,
      pageSize,
      hasNextPage,
      hasPreviousPage: page > 1,
    },
    review: handover
      ? {
          count: reviewCount,
          since: handover.since.toISOString(),
          assembly: handover.assembly,
        }
      : null,
  };
});
