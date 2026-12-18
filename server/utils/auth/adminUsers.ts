import { isOnline } from "../live/online";
import {
  and,
  eq,
  ilike,
  inArray,
  isNotNull,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { db } from "../../db";
import type { Executor } from "../../db/types";
import { permissions, userPermissions, users } from "../../db/schema";
import {
  ADMIN_USERS_ACCESS_FILTERS,
  type AdminUsersAccessFilter,
} from "~~/shared/constants/domain";
import {
  ALL_PERMISSION_KEYS,
  type PermissionKey,
} from "~~/shared/constants/permissions";
import type { AdminUserDto, AdminUsersCursor } from "~~/shared/types/api";
import { accountAvatarText } from "~~/shared/utils/accountAvatar";
import { toMemberRef } from "../members/dto";
import { avatarUrl } from "./avatarFiles";

/**
 * The user row the admin users list returns (GET /api/admin/users), shared by
 * the endpoints that change one user so the client can replace it in place
 * (AdminUserDto). `member` is the member the account acts for
 * (users.memberId); `extraPermissions` are the permissions granted to the
 * user on top of their role (user_permissions), in catalog order;
 * `accessRevokedAt` and `accessRevokedReason` say when and why the account
 * lost access to the platform (null while it has access). `image` is the
 * stored photo's URL (ADMIN_USER_RELATIONS `avatar`), never `users.image`.
 */
export const ADMIN_USER_COLUMNS = {
  id: true,
  name: true,
  email: true,
  roleId: true,
  memberId: true,
  externalRole: true,
  externalName: true,
  externalInitials: true,
  university: true,
  universityAcronym: true,
  lastRoleSyncAt: true,
  accessRevokedAt: true,
  accessRevokedReason: true,
  createdAt: true,
} as const;

// Which accounts GET /api/admin/users lists: shared/constants/domain.ts,
// which the Usuarios page reads too. The query's schema is
// shared/utils/schemas/adminUsers.ts.
export { ADMIN_USERS_ACCESS_FILTERS };
export type { AdminUsersAccessFilter };

/** The `where` of the users list for an access filter; none for `all`. */
export function adminUsersAccessWhere(
  access: AdminUsersAccessFilter,
): SQL | undefined {
  switch (access) {
    case "revoked":
      return isNotNull(users.accessRevokedAt);
    case "extra":
      // Written out, as in adminUsersSearchWhere.
      return sql`${users.id} in (select up.user_id from user_permissions up)`;
    default:
      return undefined;
  }
}

/**
 * The keyset condition of a page after `cursor`: the rows after it in
 * (name, id), the list's order. None on the first page. Written out, as
 * adminUsersSearchWhere.
 */
export function adminUsersAfterWhere(
  cursor: AdminUsersCursor | undefined,
): SQL | undefined {
  if (!cursor) return undefined;
  return sql`(${users.name}, ${users.id}) > (${cursor.name}::text, ${cursor.id}::text)`;
}

/** The text anywhere, with `%`, `_` and `\` matching themselves. */
function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/**
 * The `where` of a search in the users list: the text anywhere in the name,
 * the email or the intranet initials, or in the acronym or the name of the
 * member the account acts for. None for an empty search.
 */
export function adminUsersSearchWhere(q: string | undefined): SQL | undefined {
  if (!q) return undefined;
  const pattern = likePattern(q);
  return or(
    ilike(users.name, pattern),
    ilike(users.email, pattern),
    ilike(users.externalInitials, pattern),
    // Written out: the relational query (db.query.users.findMany) rewrites
    // every column in its `where` to the users table, members' included.
    sql`${users.memberId} in (select m.id from members m where m.acronym ilike ${pattern} or m.name ilike ${pattern})`,
  );
}

/** The `where` of the role filter: the accounts holding it; none without one. */
export function adminUsersRoleWhere(
  roleId: string | undefined,
): SQL | undefined {
  return roleId ? eq(users.roleId, roleId) : undefined;
}

/** Every filter of the users list together, and the page's start. */
export function adminUsersWhere(
  access: AdminUsersAccessFilter,
  q: string | undefined,
  roleId?: string,
  cursor?: AdminUsersCursor,
): SQL | undefined {
  return and(
    adminUsersAccessWhere(access),
    adminUsersSearchWhere(q),
    adminUsersRoleWhere(roleId),
    adminUsersAfterWhere(cursor),
  );
}

export const ADMIN_USER_RELATIONS = {
  role: { columns: { id: true, name: true } },
  member: {
    columns: {
      id: true,
      acronym: true,
      name: true,
      kind: true,
      universityAcronym: true,
    },
  },
  avatar: { columns: { file: true } },
} as const;

function findAdminUser(userId: string) {
  return db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: ADMIN_USER_COLUMNS,
    with: ADMIN_USER_RELATIONS,
  });
}

/** A users row read with ADMIN_USER_COLUMNS and ADMIN_USER_RELATIONS. */
export type AdminUserBase = NonNullable<
  Awaited<ReturnType<typeof findAdminUser>>
>;

/** Permissions granted per user, for these users, in catalog order. */
export async function loadExtraPermissions(
  executor: Executor,
  userIds: string[],
): Promise<Map<string, PermissionKey[]>> {
  const result = new Map<string, PermissionKey[]>();
  if (userIds.length === 0) return result;
  const rows = await executor
    .select({ userId: userPermissions.userId, key: permissions.key })
    .from(userPermissions)
    .innerJoin(permissions, eq(permissions.id, userPermissions.permissionId))
    .where(inArray(userPermissions.userId, userIds));
  const keysByUser = new Map<string, Set<string>>();
  for (const row of rows) {
    const keys = keysByUser.get(row.userId) ?? new Set<string>();
    keys.add(row.key);
    keysByUser.set(row.userId, keys);
  }
  for (const [userId, keys] of keysByUser) {
    result.set(
      userId,
      ALL_PERMISSION_KEYS.filter((key) => keys.has(key)),
    );
  }
  return result;
}

/**
 * Rows read with ADMIN_USER_COLUMNS and ADMIN_USER_RELATIONS as the client
 * reads them (AdminUserDto): `extraPermissions`, `online` and `avatarText`
 * added, the university acronyms folded into `avatarText`, the stored photo
 * into `image` (its URL, or null) and the dates as the ISO strings JSON
 * would make of them.
 */
export async function withExtraPermissions(
  rows: AdminUserBase[],
): Promise<AdminUserDto[]> {
  const extra = await loadExtraPermissions(
    db,
    rows.map((row) => row.id),
  );
  const now = Date.now();
  return rows.map(({ universityAcronym, member, avatar, ...row }) => ({
    ...row,
    lastRoleSyncAt: row.lastRoleSyncAt?.toISOString() ?? null,
    accessRevokedAt: row.accessRevokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    member: member ? toMemberRef(member) : null,
    image: avatarUrl(avatar?.file),
    avatarText: accountAvatarText({ universityAcronym }, member),
    extraPermissions: extra.get(row.id) ?? [],
    // Whether it used the platform lately (server/utils/live/online.ts).
    online: isOnline(row.id, now),
  }));
}

export async function loadAdminUser(
  userId: string,
): Promise<AdminUserDto | undefined> {
  const row = await findAdminUser(userId);
  if (!row) return undefined;
  const [withExtra] = await withExtraPermissions([row]);
  return withExtra;
}
