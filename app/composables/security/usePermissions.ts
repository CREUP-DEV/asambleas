import type { PermissionKey } from "~~/shared/constants/permissions";

/**
 * Role and permission checks for the UI, built on `useMe` (GET /api/me).
 * Kept for the existing callers; new code can use `useMe` directly.
 */
export const usePermissions = () => {
  const { me, loaded, permissions, isAdmin, can, refresh, clear } = useMe();

  const roleName = computed(() => me.value?.role ?? null);

  /** Loads the permissions. Never throws, so it cannot break navigation. */
  const fetchPermissions = async (): Promise<void> => {
    await refresh();
  };

  const hasPermission = (key: PermissionKey) => can(key);

  // No helper by role name: what a screen shows follows a permission
  // (hasPermission) or a server flag (`can.*`), never the role's name.
  return {
    permissions,
    roleName,
    loaded,
    fetchPermissions,
    hasPermission,
    clear,
    isAdmin,
  };
};
