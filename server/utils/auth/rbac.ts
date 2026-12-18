import type { H3Event } from "h3";
import { createError } from "h3";
import { eq } from "drizzle-orm";
import { db } from "../../db";
import { rolePermissions, permissions, userPermissions } from "../../db/schema";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import {
  ALL_PERMISSION_KEYS,
  PERMISSION_KEYS,
  type PermissionKey,
} from "~~/shared/constants/permissions";
import {
  getAuthUserWithRole,
  requireAuth,
  type AuthSession,
} from "./requireAuth";
import type { ImpersonationContext } from "./impersonation";
import { requireActor, type Actor } from "../domain/actor";

interface CacheEntry {
  permissions: PermissionKey[];
  expiresAt: number;
}

/**
 * How long a role's or a user's permissions are kept. Both writers
 * (PUT /api/admin/roles/[id]/permissions and PUT
 * /api/admin/users/[id]/permissions) invalidate their entry after commit,
 * so the TTL only bounds changes made outside the app (`pnpm db:seed`, SQL).
 */
export const PERMISSION_CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX_ENTRIES = 50;
const USER_CACHE_MAX_ENTRIES = 500;
/** Role id -> the role's permissions. */
const permissionCache = new Map<string, CacheEntry>();
/** User id -> permissions granted to that user on top of the role. */
const userPermissionCache = new Map<string, CacheEntry>();
/**
 * Reads in flight, by the same keys: concurrent requests with a cold entry
 * share one query. Invalidating drops the read in flight too, so a read
 * that started before a write commits never fills the cache.
 */
const permissionLoads = new Map<string, Promise<PermissionKey[]>>();
const userPermissionLoads = new Map<string, Promise<PermissionKey[]>>();

/**
 * The cached keys of `key`, or one shared read of them. A read stores its
 * result only while it is still the one in flight for the key (nothing
 * invalidated it meanwhile); a failed read stores nothing.
 */
function cachedPermissions(
  cache: Map<string, CacheEntry>,
  loads: Map<string, Promise<PermissionKey[]>>,
  maxEntries: number,
  key: string,
  read: () => Promise<PermissionKey[]>,
): Promise<PermissionKey[]> {
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return Promise.resolve(cached.permissions);
  }
  const pending = loads.get(key);
  if (pending) return pending;

  const load = read().then(
    (keys) => {
      if (loads.get(key) === load) {
        loads.delete(key);
        cache.set(key, {
          permissions: keys,
          expiresAt: Date.now() + PERMISSION_CACHE_TTL_MS,
        });
        pruneCache(cache, maxEntries);
      }
      return keys;
    },
    (error: unknown) => {
      if (loads.get(key) === load) loads.delete(key);
      throw error;
    },
  );
  loads.set(key, load);
  return load;
}

function pruneCache(cache: Map<string, CacheEntry>, maxEntries: number) {
  if (cache.size <= maxEntries) {
    return;
  }

  const now = Date.now();
  for (const [key, entry] of cache) {
    if (entry.expiresAt <= now) {
      cache.delete(key);
    }
  }

  if (cache.size > maxEntries) {
    const oldest = [...cache.entries()].sort(
      (a, b) => a[1].expiresAt - b[1].expiresAt,
    );
    const toRemove = oldest.slice(0, cache.size - maxEntries);
    for (const [key] of toRemove) {
      cache.delete(key);
    }
  }
}

/** Permissions of a role (role_permissions). See getEffectivePermissions for a user's. */
export function getUserPermissions(roleId: string): Promise<PermissionKey[]> {
  return cachedPermissions(
    permissionCache,
    permissionLoads,
    CACHE_MAX_ENTRIES,
    roleId,
    async () => {
      const rows = await db
        .select({ key: permissions.key })
        .from(rolePermissions)
        .innerJoin(
          permissions,
          eq(rolePermissions.permissionId, permissions.id),
        )
        .where(eq(rolePermissions.roleId, roleId));
      return rows.map((r) => r.key as PermissionKey);
    },
  );
}

/** Permissions granted to one user on top of their role (user_permissions). */
export function getUserExtraPermissions(
  userId: string,
): Promise<PermissionKey[]> {
  return cachedPermissions(
    userPermissionCache,
    userPermissionLoads,
    USER_CACHE_MAX_ENTRIES,
    userId,
    async () => {
      const rows = await db
        .select({ key: permissions.key })
        .from(userPermissions)
        .innerJoin(
          permissions,
          eq(userPermissions.permissionId, permissions.id),
        )
        .where(eq(userPermissions.userId, userId));
      return rows.map((row) => row.key as PermissionKey);
    },
  );
}

/**
 * A user's permissions: every key for Admin, otherwise the role's
 * permissions plus those granted to the user (mergePermissions). A user
 * without a role keeps only their own grants. The keys as granted: a key
 * another implies (PERMISSION_IMPLIED_BY) is never added here, since
 * adminGrantViolation reads this list to decide what the caller may grant;
 * checks apply the implication through holdsPermission.
 */
export async function getEffectivePermissions(user: {
  id: string;
  role: { id: string; name: string } | null;
}): Promise<PermissionKey[]> {
  if (isAdmin(user.role?.name)) return [...ALL_PERMISSION_KEYS];
  const [rolePermissionKeys, extra] = await Promise.all([
    user.role ? getUserPermissions(user.role.id) : Promise.resolve([]),
    getUserExtraPermissions(user.id),
  ]);
  return mergePermissions(rolePermissionKeys, extra);
}

/**
 * Role permissions plus a user's own grants, without duplicates and in the
 * catalog order (ALL_PERMISSION_KEYS). Keys that are not in the catalog
 * (a removed permission still in the database) are dropped.
 */
export function mergePermissions(
  rolePermissionKeys: readonly string[],
  extra: readonly string[],
): PermissionKey[] {
  const keys = new Set<string>([...rolePermissionKeys, ...extra]);
  return ALL_PERMISSION_KEYS.filter((key) => keys.has(key));
}

/** Call after the transaction that changed a role's permissions commits. */
export function invalidatePermissionCache(roleId: string) {
  permissionCache.delete(roleId);
  permissionLoads.delete(roleId);
}

/** Call after the transaction that changed a user's own grants commits. */
export function invalidateUserPermissionCache(userId: string) {
  userPermissionCache.delete(userId);
  userPermissionLoads.delete(userId);
}

/**
 * Empties every permission cache of this process. For tests only: a request
 * that changes grants calls invalidatePermissionCache or
 * invalidateUserPermissionCache instead.
 */
export function clearPermissionCacheForTests() {
  permissionCache.clear();
  userPermissionCache.clear();
  permissionLoads.clear();
  userPermissionLoads.clear();
}

export function isAdmin(roleName: string | null | undefined): boolean {
  return roleName === SYSTEM_ROLES.ADMIN;
}

/**
 * The request's auth context for every section handler
 * (server/handlers/adminSection.ts and protectedSection.ts): the session (401 without one)
 * and the effective user, which also refuses an account that lost access
 * (401) and resolves the impersonation the request runs under. It checks no
 * permission: each endpoint checks its own.
 */
export async function attachAuthContext(event: H3Event): Promise<AuthSession> {
  const session = await requireAuth(event);
  await getAuthUserWithRole(event);
  return session;
}

/**
 * The keys that manage access: users, their roles, member links and grants
 * need user:manage_roles; roles and the permission catalog need
 * role:manage_permissions. A non-Admin never takes them away from its own
 * role (`own_role` in adminGrantViolation). They open no section by
 * themselves: each /api/admin endpoint checks its own key. The
 * association's Secretaría and Presidencia hold both; Admin has every key.
 */
export const ACCESS_MANAGEMENT_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSION_KEYS.USER_MANAGE_ROLES,
  PERMISSION_KEYS.ROLE_MANAGE_PERMISSIONS,
];

/** Whether `permissions` include at least one of `keys`. */
export function hasAnyPermission(
  permissions: readonly string[],
  keys: readonly PermissionKey[],
): boolean {
  return keys.some((key) => permissions.includes(key));
}

/**
 * What requireAnyPermission and requireAdmin return: who is acting and
 * what they hold, read from the request's Actor (requireActor), which is
 * also at hand as `actor` for the domain helpers. Take the caller's
 * identity from `user`, never from `session.user` (the session stays the
 * real Admin's while impersonating).
 */
export interface AdminCaller {
  session: AuthSession;
  /** The caller is an Admin: the only one who may touch the Admin role. */
  admin: boolean;
  /** The effective user (the account acted as, while impersonating). */
  user: { id: string; role: { id: string; name: string } | null };
  /** The caller's effective permissions (every key for an Admin). */
  permissions: PermissionKey[];
  /**
   * The impersonation the request runs under, or null. Pass the caller to
   * recordAudit as `actor` and it records both.
   */
  impersonation: ImpersonationContext | null;
  /** The request's Actor (requireActor), the same object the domain reads. */
  actor: Actor;
}

/**
 * The session and the request's Actor for the admin callers. A session
 * whose account row is gone answers 403 «Sin rol asignado», as these
 * callers always did (requireActor alone would answer 401).
 */
async function loadCaller(
  event: H3Event,
  refusal: string,
): Promise<{ session: AuthSession; actor: Actor }> {
  const session = await requireAuth(event);
  const user = await getAuthUserWithRole(event);
  if (!user) {
    throw createError({ statusCode: 403, message: refusal });
  }
  return { session, actor: await requireActor(event) };
}

function toAdminCaller(session: AuthSession, actor: Actor): AdminCaller {
  return {
    session,
    admin: actor.isAdmin,
    user: { id: actor.user.id, role: actor.user.role ?? null },
    permissions: actor.permissions,
    impersonation: actor.impersonation,
    actor,
  };
}

/**
 * Requires at least one of these permissions (Admin passes through the
 * bypass, as with `actor.can`). Returns the session, whether the user is an Admin
 * (for the changes only an Admin may make: giving or taking the Admin role,
 * its own account and role), the caller's permissions (adminGrantViolation)
 * and the request's Actor.
 */
export async function requireAnyPermission(
  event: H3Event,
  keys: readonly PermissionKey[],
): Promise<AdminCaller> {
  const { session, actor } = await loadCaller(event, "Sin rol asignado");
  if (!actor.isAdmin && !hasAnyPermission(actor.permissions, keys)) {
    throw createError({
      statusCode: 403,
      message: "No tienes permiso para realizar esta acción",
    });
  }
  return toAdminCaller(session, actor);
}

/** Messages for adminGrantViolation. */
export const ADMIN_GRANT_MESSAGES = {
  own_account:
    "Solo un Admin puede cambiar los permisos o el miembro de su propia cuenta",
  own_user_role: "Solo un Admin puede cambiar su propio rol",
  own_role:
    "No puedes quitar a tu propio rol los permisos de gestionar usuarios y roles: perderías el acceso a esta sección",
  not_held: "Solo puedes dar o quitar permisos que tú también tienes",
  leadership:
    "Solo un Admin puede cambiar el rol o los permisos de la Secretaría y la Presidencia",
} as const;

/**
 * The association's Secretaría and Presidencia hold every permission; only
 * an Admin changes those roles' permissions, gives or takes them, or changes
 * the extra permissions of someone who holds them, so neither can strip the
 * other.
 */
export const LEADERSHIP_ROLES: readonly string[] = [
  SYSTEM_ROLES.SECRETARIA,
  SYSTEM_ROLES.PRESIDENCIA,
];

/** True when a non-Admin change touches a leadership role (see LEADERSHIP_ROLES). */
export function touchesLeadershipRole(
  admin: boolean,
  roleNames: readonly (string | null | undefined)[],
): boolean {
  return (
    !admin &&
    roleNames.some((name) => !!name && LEADERSHIP_ROLES.includes(name))
  );
}

/**
 * Why a non-Admin may not make this change in the admin section, or null
 * when it may (docs/api.md, "Admin section"). Holding user:manage_roles or
 * role:manage_permissions must not let anyone raise their own access nor
 * lock themselves out:
 * - `own_account`: the grants and member link of one's own account;
 * - `own_user_role`: which role one's own account holds;
 * - `own_role`: taking user:manage_roles or role:manage_permissions
 *   (ACCESS_MANAGEMENT_PERMISSIONS) away from the role one holds. Other
 *   changes to that role follow the next rule;
 * - `not_held`: adding or removing a key the caller does not hold itself
 *   (only the keys that change count, so saving an unchanged list that
 *   contains such a key is fine).
 * `target` says what changes: the grants or member link of an account,
 * the role an account holds (`user_role`) or the permissions of a role.
 * An Admin passes every check: it holds every key anyway.
 */
export function adminGrantViolation(input: {
  admin: boolean;
  callerPermissions: readonly string[];
  ownTarget: boolean;
  target: "account" | "user_role" | "role";
  before?: readonly string[];
  after?: readonly string[];
}): keyof typeof ADMIN_GRANT_MESSAGES | null {
  if (input.admin) return null;
  if (input.ownTarget && input.target === "account") return "own_account";
  if (input.ownTarget && input.target === "user_role") return "own_user_role";
  if (input.before && input.after) {
    const before = new Set(input.before);
    const after = new Set(input.after);
    if (
      input.ownTarget &&
      ACCESS_MANAGEMENT_PERMISSIONS.some(
        (key) => before.has(key) && !after.has(key),
      )
    ) {
      return "own_role";
    }
    const changed = [
      ...input.after.filter((key) => !before.has(key)),
      ...input.before.filter((key) => !after.has(key)),
    ];
    if (changed.some((key) => !input.callerPermissions.includes(key))) {
      return "not_held";
    }
  }
  return null;
}

/**
 * Requires the effective user to be an Admin (the role, never a permission
 * key: Secretaría and Presidencia hold every key). While an Admin acts as
 * another account the effective user is that account, never an Admin, so
 * this answers 403 then: Admin-only pages and endpoints are out of reach
 * until the Admin goes back to their account.
 */
export async function requireAdmin(event: H3Event): Promise<AdminCaller> {
  const refusal = "Acceso restringido a administradores";
  const { session, actor } = await loadCaller(event, refusal);
  if (!actor.isAdmin) {
    throw createError({ statusCode: 403, message: refusal });
  }
  return toAdminCaller(session, actor);
}
