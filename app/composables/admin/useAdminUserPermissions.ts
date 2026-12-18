import type { useApi } from "~/composables/api/useApi";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import {
  ALL_PERMISSION_KEYS,
  PERMISSION_DESCRIPTION_I18N_KEYS,
  type PermissionKey,
} from "~~/shared/constants/permissions";
import type { PermissionsBody } from "~~/shared/types/api";
import type { AdminUsersList } from "./useAdminUsersList";
import {
  POWERFUL_PERMISSIONS,
  addsToRole,
  displayName,
  type UserRow,
} from "./-users";

/**
 * The permissions each role gives, loaded by role id as «Usuarios» needs
 * them (GET /api/admin/roles/[id]/permissions). Registers nothing: the
 * page loads every role's from useAdminUserPermissions.
 */
export function useAdminRolePermissions(
  api: Pick<ReturnType<typeof useApi>, "get">,
) {
  /** Permissions each role gives, by role id. */
  const rolePermissions = ref<Record<string, PermissionKey[]>>({});
  /** Roles whose permissions are loading or could not be loaded, by role id. */
  const roleLoad = ref<Record<string, "loading" | "failed">>({});

  function setRoleLoad(roleId: string, state: "loading" | "failed" | null) {
    const next = Object.fromEntries(
      Object.entries(roleLoad.value).filter(([id]) => id !== roleId),
    );
    if (state) next[roleId] = state;
    roleLoad.value = next;
  }

  async function loadRolePermissions(roleId: string): Promise<void> {
    if (rolePermissions.value[roleId] || roleLoad.value[roleId] === "loading") {
      return;
    }
    setRoleLoad(roleId, "loading");
    try {
      const result = await api.get<{ permissions: PermissionKey[] }>(
        `/api/admin/roles/${encodeURIComponent(roleId)}/permissions`,
      );
      rolePermissions.value = {
        ...rolePermissions.value,
        [roleId]: result.permissions ?? [],
      };
      setRoleLoad(roleId, null);
    } catch {
      setRoleLoad(roleId, "failed");
    }
  }

  /** What a role gives; null while it loads or if it could not be loaded. */
  function permissionsOfRole(
    role: UserRow["role"] | undefined,
  ): PermissionKey[] | null {
    if (!role) return [];
    if (role.name === SYSTEM_ROLES.ADMIN) return [...ALL_PERMISSION_KEYS];
    return rolePermissions.value[role.id] ?? null;
  }

  return { roleLoad, loadRolePermissions, permissionsOfRole };
}

export type AdminRolePermissions = ReturnType<typeof useAdminRolePermissions>;

/**
 * The extra permissions of «Usuarios»: the "+N" badge of each row (which
 * loads every role's permissions once, in the browser) and the dialog that
 * gives or takes them (PUT /api/admin/users/[id]/permissions).
 */
export function useAdminUserPermissions(
  list: AdminUsersList,
  roles: AdminRolePermissions,
) {
  const { t, te, toast, api, refreshUsers, rolesData, ownAccountLocked } = list;
  const { roleLoad, loadRolePermissions, permissionsOfRole } = roles;

  function permissionLabel(key: PermissionKey): string {
    const i18nKey = PERMISSION_DESCRIPTION_I18N_KEYS[key];
    return i18nKey && te(i18nKey) ? t(i18nKey) : key;
  }

  function permissionHelp(key: PermissionKey): string | undefined {
    return POWERFUL_PERMISSIONS.has(key)
      ? t("admin.users.permissions.powerfulHelp")
      : undefined;
  }

  /** The label (name and help) fills the row, so all of it toggles. */
  const permissionSwitchUi = {
    root: "w-full",
    wrapper: "flex-1",
    label: "block cursor-pointer",
  };

  // The badge on each row needs every role's permissions: there are few
  // roles, so they load once, in the browser. A failure only shows in the
  // dialog.
  function loadAllRolePermissions(): void {
    for (const role of rolesData.value?.data ?? []) {
      if (role.name !== SYSTEM_ROLES.ADMIN) void loadRolePermissions(role.id);
    }
  }
  onMounted(loadAllRolePermissions);
  watch(() => rolesData.value?.data, loadAllRolePermissions);

  /** Grants that add to the person's role, in catalog order. */
  function extraKeys(user: UserRow): PermissionKey[] {
    const fromRole = permissionsOfRole(user.role);
    const stored = user.extraPermissions ?? [];
    return ALL_PERMISSION_KEYS.filter(
      (key) => stored.includes(key) && addsToRole(key, fromRole),
    );
  }

  /** How many: the "+N" badge on the row. */
  function extraCount(user: UserRow): number {
    return extraKeys(user).length;
  }

  /** The extras in words, for the badge's tooltip and its accessible name. */
  function extraLabels(user: UserRow): string[] {
    return extraKeys(user).map(permissionLabel);
  }

  const permissionsTarget = ref<UserRow | null>(null);
  const permissionsDraft = ref<Set<PermissionKey>>(new Set());
  const permissionsSaving = ref(false);

  const permissionsOpen = computed({
    get: () => permissionsTarget.value !== null,
    set: (open: boolean) => {
      if (!open && !permissionsSaving.value) permissionsTarget.value = null;
    },
  });

  function openPermissions(user: UserRow): void {
    if (ownAccountLocked(user)) return;
    permissionsTarget.value = user;
    permissionsDraft.value = new Set(user.extraPermissions ?? []);
    const role = user.role;
    if (role && role.name !== SYSTEM_ROLES.ADMIN) {
      void loadRolePermissions(role.id);
    }
  }

  const targetIsAdmin = computed(
    () => permissionsTarget.value?.role?.name === SYSTEM_ROLES.ADMIN,
  );

  /** What the target's role already gives; null while it loads or failed. */
  const targetRolePermissions = computed<PermissionKey[] | null>(() =>
    permissionsOfRole(permissionsTarget.value?.role),
  );

  /** Whether the dialog can list the role's permissions yet. */
  const targetRoleState = computed<"ready" | "loading" | "failed">(() => {
    if (targetRolePermissions.value !== null) return "ready";
    const roleId = permissionsTarget.value?.role?.id;
    return roleId && roleLoad.value[roleId] === "failed" ? "failed" : "loading";
  });

  function retryRolePermissions(): void {
    const role = permissionsTarget.value?.role;
    if (role) void loadRolePermissions(role.id);
  }

  const includedByRole = computed(() =>
    ALL_PERMISSION_KEYS.filter((key) =>
      (targetRolePermissions.value ?? []).includes(key),
    ),
  );

  /**
   * What can be switched on as an extra: whatever the role does not give,
   * managing users and roles included (those open the admin pages too).
   */
  const grantable = computed(() =>
    ALL_PERMISSION_KEYS.filter((key) => !includedByRole.value.includes(key)),
  );

  /**
   * Grants stored for the person that add nothing now, because their role
   * already gives them. They are listed so they can be removed; saving keeps
   * the ones left on.
   */
  const redundantGrants = computed(() => {
    const stored = permissionsTarget.value?.extraPermissions ?? [];
    return ALL_PERMISSION_KEYS.filter(
      (key) => stored.includes(key) && includedByRole.value.includes(key),
    );
  });

  /** The server did not say which extras the person has: saving would guess. */
  const extrasUnknown = computed(
    () =>
      permissionsTarget.value !== null &&
      permissionsTarget.value.extraPermissions === undefined,
  );

  const permissionsChanged = computed(() => {
    const before = new Set(permissionsTarget.value?.extraPermissions ?? []);
    const after = permissionsDraft.value;
    return (
      before.size !== after.size || [...after].some((key) => !before.has(key))
    );
  });

  /** Extras the person will have that the role does not already give. */
  const draftExtraCount = computed(
    () =>
      grantable.value.filter((key) => permissionsDraft.value.has(key)).length,
  );

  function toggleExtra(key: PermissionKey, value: boolean): void {
    const next = new Set(permissionsDraft.value);
    if (value) next.add(key);
    else next.delete(key);
    permissionsDraft.value = next;
  }

  async function savePermissions(): Promise<void> {
    const user = permissionsTarget.value;
    if (!user || permissionsSaving.value || extrasUnknown.value) return;
    if (ownAccountLocked(user)) return;
    permissionsSaving.value = true;
    try {
      // Grants that add nothing now (the role gives them) are kept unless
      // switched off: the role may change.
      const permissions = ALL_PERMISSION_KEYS.filter((key) =>
        permissionsDraft.value.has(key),
      );
      await api.send(
        `/api/admin/users/${encodeURIComponent(user.id)}/permissions`,
        {
          method: "PUT",
          body: { permissions } satisfies PermissionsBody,
        },
      );
      const message = t("admin.users.permissions.saved", {
        user: displayName(user),
      });
      toast.add({ title: message, color: "success", icon: "i-lucide-check" });
      permissionsSaving.value = false;
      permissionsTarget.value = null;
      await refreshUsers();
    } catch (error) {
      api.notifyError(error, "admin.users.permissions.saveFailed");
    } finally {
      permissionsSaving.value = false;
    }
  }

  return {
    permissionLabel,
    permissionHelp,
    permissionSwitchUi,
    extraKeys,
    extraCount,
    extraLabels,
    permissionsTarget,
    permissionsDraft,
    permissionsSaving,
    permissionsOpen,
    openPermissions,
    targetIsAdmin,
    targetRoleState,
    retryRolePermissions,
    includedByRole,
    grantable,
    redundantGrants,
    extrasUnknown,
    permissionsChanged,
    draftExtraCount,
    toggleExtra,
    savePermissions,
  };
}
