/**
 * The pure part of «Usuarios» (app/pages/admin/usuarios.vue): the rows of
 * GET /api/admin/users as the page reads them, the filters it takes, how an
 * account is named and which roles only an Admin gives. The page's
 * controller is the `useAdminUser*` composables of this folder (ARQ-13).
 *
 * The leading dash keeps it out of Nuxt's auto-imports; import it by path.
 */
import {
  ADMIN_USERS_ACCESS_FILTERS,
  ADMIN_USERS_PAGE_DEFAULT_LIMIT,
  type AdminUsersAccessFilter,
} from "~~/shared/constants/domain";
import type { AccessRevokedReason } from "~~/shared/constants/activity";
import {
  PERMISSION_KEYS,
  type PermissionKey,
} from "~~/shared/constants/permissions";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import type {
  AdminUserDto,
  AdminUsersPageDto,
  MemberDto,
} from "~~/shared/types/api";

/** A row of GET /api/admin/users, as the server sends it (ARQ-48). */
export type UserRow = AdminUserDto;

/** A row of the table: the user with its linked member resolved. */
export interface UserTableRow extends UserRow {
  member: MemberDto | null;
}

/** GET /api/admin/users. */
export type UsersResponse = AdminUsersPageDto;

/** Accounts per page (`limit`). */
export const PAGE_SIZE = ADMIN_USERS_PAGE_DEFAULT_LIMIT;

/**
 * Every account, only those that lost access to the platform, or those with
 * permissions on top of their role: the filters GET /api/admin/users takes.
 */
export type AccessFilter = AdminUsersAccessFilter;

export function toAccessFilter(value: unknown): AccessFilter {
  return ADMIN_USERS_ACCESS_FILTERS.find((filter) => filter === value) ?? "all";
}

/** Sentinel for "every role" in the role filter. */
export const ALL_ROLES = "__all__";

/** Sentinel for "no member" in the member select. */
export const NO_MEMBER = "__none__";

export function isAdminRoleName(name: string | null | undefined): boolean {
  return name === SYSTEM_ROLES.ADMIN;
}

/** Secretaría and Presidencia: only an Admin gives, takes or changes them. */
export function isLeadershipRoleName(name: string | null | undefined): boolean {
  return name === SYSTEM_ROLES.SECRETARIA || name === SYSTEM_ROLES.PRESIDENCIA;
}

/** Why an account lost access, in words; one key per reason. */
export const ACCESS_REVOKED_REASON_KEYS: Record<AccessRevokedReason, string> = {
  intranet_deleted: "admin.users.access.reasons.intranetDeleted",
};

export function isRevoked(user: UserRow): boolean {
  return Boolean(user.accessRevokedAt);
}

/** Acting for a member, it presents only with these (SEG-8). */
export const LINK_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSION_KEYS.DOCUMENT_CREATE,
  PERMISSION_KEYS.AMENDMENT_CREATE,
];

/**
 * Managing users or roles opens the administration and lets the person
 * give any permission but Administrator: said next to those two switches.
 */
export const POWERFUL_PERMISSIONS: ReadonlySet<PermissionKey> = new Set([
  PERMISSION_KEYS.USER_MANAGE_ROLES,
  PERMISSION_KEYS.ROLE_MANAGE_PERMISSIONS,
]);

/**
 * Whether a stored grant adds something the role does not give. Until the
 * role's permissions load, every grant counts.
 */
export function addsToRole(
  key: PermissionKey,
  fromRole: PermissionKey[] | null,
): boolean {
  return !(fromRole?.includes(key) ?? false);
}

/**
 * The account's name with its university when the name leaves it out:
 * many councils sign in as just "Consejo de Estudiantes".
 */
export function accountName(user: UserRow): string {
  const name = user.name.trim();
  const university = user.university?.trim();
  if (!university || name.toLowerCase().includes(university.toLowerCase())) {
    return name;
  }
  return name ? `${name} · ${university}` : university;
}

/** How the page names an account: its name (and university), or its email. */
export function displayName(user: UserRow): string {
  return accountName(user) || user.email;
}
