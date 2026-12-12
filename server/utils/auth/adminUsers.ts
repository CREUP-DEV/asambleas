import { isOnline } from "../live/online";
import {
  and,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { z } from "zod/v4";
import { db } from "../../db";
import type { Executor } from "../../db/types";
import {
  assemblies,
  permissions,
  userPermissions,
  users,
} from "../../db/schema";
import { AUDIT_ACTIONS } from "~~/shared/constants/activity";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import {
  ALL_PERMISSION_KEYS,
  type PermissionKey,
} from "~~/shared/constants/permissions";
import type { MemberRef } from "~~/shared/types/api";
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

/**
 * Which accounts GET /api/admin/users lists: every one (`all`, the default),
 * only those that lost access to the platform (`revoked`), those with
 * permissions on top of their role (`extra`), or those due for review after
 * the last AGO (`review`, adminUsersReviewWhere; SEG-9).
 */
export const ADMIN_USERS_ACCESS_FILTERS = [
  "all",
  "revoked",
  "extra",
  "review",
] as const;
export type AdminUsersAccessFilter =
  (typeof ADMIN_USERS_ACCESS_FILTERS)[number];

/**
 * The query of GET /api/admin/users: a page, the access filter and a search
 * (`q`: part of the name, the email, the intranet initials or the acronym or
 * name of the member the account acts for; blank is none).
 */
export const adminUsersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
  access: z.enum(ADMIN_USERS_ACCESS_FILTERS).default("all"),
  q: z
    .string()
    .max(100)
    .optional()
    .transform((value) => value?.trim() || undefined),
  /** A role's id: only the accounts that hold it. */
  role: z
    .string()
    .max(64)
    .optional()
    .transform((value) => value?.trim() || undefined),
});

/**
 * The `where` of the users list for an access filter; none for `all`.
 * `review` needs the moment from which grants count as current
 * (loadReviewSince); without one (no AGO closed yet) it lists nobody.
 */
export function adminUsersAccessWhere(
  access: AdminUsersAccessFilter,
  reviewSince: Date | null = null,
): SQL | undefined {
  switch (access) {
    case "revoked":
      return isNotNull(users.accessRevokedAt);
    case "extra":
      // Written out, as in adminUsersSearchWhere.
      return sql`${users.id} in (select up.user_id from user_permissions up)`;
    case "review":
      return reviewSince ? adminUsersReviewWhere(reviewSince) : sql`false`;
    default:
      return undefined;
  }
}

/**
 * The Mesa's roles, ratified at each AGO (SEG-9). Admin is not one: it runs
 * the platform, not an assembly.
 */
export const MESA_ROLE_NAMES = [
  SYSTEM_ROLES.SECRETARIA,
  SYSTEM_ROLES.PRESIDENCIA,
  SYSTEM_ROLES.MODERADOR,
] as const;

/**
 * Accounts with access due for review after the handover (SEG-9): a Mesa
 * role no `role.assign` gave since `since`, or a permission granted on top
 * of the role before it. Nothing expires by itself (the conservative choice
 * of the 2026-12-12 night batch, pending the owner's confirmation): an
 * administrator changes the role or removes
 * the permissions of whoever no longer holds the office. Written out in
 * SQL, as adminUsersSearchWhere, since the relational query rewrites every
 * column to the users table.
 */
export function adminUsersReviewWhere(since: Date): SQL {
  const sinceIso = since.toISOString();
  const mesa = sql.join(
    MESA_ROLE_NAMES.map((name) => sql`${name}`),
    sql`, `,
  );
  return sql`(${users.accessRevokedAt} is null and ((${users.roleId} in (select r.id from roles r where r.name in (${mesa})) and not exists (select 1 from audit_log a where a.target_type = 'user' and a.target_id = ${users.id} and a.action = ${AUDIT_ACTIONS.ROLE_ASSIGN} and a.created_at >= ${sinceIso}::timestamptz and (a.after ->> 'roleId') = ${users.roleId})) or exists (select 1 from user_permissions up where up.user_id = ${users.id} and up.created_at < ${sinceIso}::timestamptz)))`;
}

/**
 * The handover the review counts from: the end of the last closed AGO,
 * whose Mesa the next one replaces. Null before any AGO closed.
 */
export async function loadReviewSince(): Promise<{
  since: Date;
  assembly: { id: string; number: number; type: "AGO" };
} | null> {
  const row = await db.query.assemblies.findFirst({
    columns: { id: true, number: true, endDate: true },
    where: and(eq(assemblies.type, "AGO"), eq(assemblies.status, "closed")),
    orderBy: [desc(assemblies.endDate)],
  });
  return row
    ? {
        since: row.endDate,
        assembly: { id: row.id, number: row.number, type: "AGO" },
      }
    : null;
}

/** How many accounts are due for review since `since` (the notice's count). */
export async function countReviewDue(since: Date): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(users)
    .where(adminUsersReviewWhere(since));
  return row?.count ?? 0;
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

/** Every filter of the users list together. */
export function adminUsersWhere(
  access: AdminUsersAccessFilter,
  q: string | undefined,
  roleId?: string,
  reviewSince: Date | null = null,
): SQL | undefined {
  return and(
    adminUsersAccessWhere(access, reviewSince),
    adminUsersSearchWhere(q),
    adminUsersRoleWhere(roleId),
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

type AdminUserBase = NonNullable<Awaited<ReturnType<typeof findAdminUser>>>;

export type AdminUserRow = Awaited<
  ReturnType<typeof withExtraPermissions<AdminUserBase>>
>[number];

/** Permissions granted per user, for these users, in catalog order. */
export async function loadExtraPermissions(
  userIds: string[],
  executor: Executor = db,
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
 * reads them: `extraPermissions`, `online` and `avatarText` added, the
 * university acronyms folded into `avatarText` and the stored photo into
 * `image` (its URL, or null).
 */
export async function withExtraPermissions<
  T extends {
    id: string;
    universityAcronym: string | null;
    member: (MemberRef & { universityAcronym: string | null }) | null;
    avatar: { file: string | null } | null;
  },
>(
  rows: T[],
): Promise<
  (Omit<T, "universityAcronym" | "member" | "avatar"> & {
    member: MemberRef | null;
    image: string | null;
    avatarText: string | null;
    extraPermissions: PermissionKey[];
    online: boolean;
  })[]
> {
  const extra = await loadExtraPermissions(rows.map((row) => row.id));
  const now = Date.now();
  return rows.map(({ universityAcronym, member, avatar, ...row }) => ({
    ...row,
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
): Promise<AdminUserRow | undefined> {
  const row = await findAdminUser(userId);
  if (!row) return undefined;
  const [withExtra] = await withExtraPermissions([row]);
  return withExtra;
}
