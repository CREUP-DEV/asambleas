import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { handRoleOutlook } from "~~/shared/utils/roleSyncRules";
import { memberLabel } from "~/utils/format";
import type { AdminUsersList } from "./useAdminUsersList";
import { displayName, type UserRow } from "./-users";

/** A role change waiting for its confirmation. */
export interface PendingRoleChange {
  userId: string;
  userName: string;
  roleId: string;
  roleName: string;
  /** An Admin changing their own role: they give up the Admin role. */
  self: boolean;
  /** The account as listed: its intranet type, role and member. */
  user: UserRow;
  /** The chosen role's stored name (roleName is its label). */
  roleKey: string;
}

/**
 * Changing an account's role in «Usuarios»: the pick, its confirmation (with
 * what the next sign-in makes of it, and the offer to unlink the member of
 * an account given Otro, SEG-8) and PUT /api/admin/users/[id]/role.
 */
export function useAdminUserRoleChange(list: AdminUsersList) {
  const {
    t,
    toast,
    api,
    can,
    refreshMe,
    localePath,
    refreshUsers,
    rolesData,
    roleName,
    roleOptions,
    roleLocked,
    isSelf,
    ownAccountLocked,
    membersById,
  } = list;

  const changingUserId = ref<string | null>(null);
  const pendingChange = ref<PendingRoleChange | null>(null);
  /** «Desvincular también…», ticked each time the dialog opens (SEG-8). */
  const unlinkOnDemote = ref(true);

  // Re-mounts the role selects when a change is cancelled, so they show the
  // stored role again instead of the one picked.
  const selectResetKey = ref(0);
  watch(pendingChange, (value) => {
    if (value === null) selectResetKey.value += 1;
    unlinkOnDemote.value = true;
  });

  /**
   * What the next sign-in makes of the role being given, while the Intranet
   * keeps the account's type (handRoleOutlook): it moves to another role, or
   * it stays as a hand fix until the Intranet changes the type. Null when
   * there is nothing to say.
   */
  const roleChangeForecast = computed(() => {
    const change = pendingChange.value;
    if (!change) return null;
    return handRoleOutlook({
      externalRole: change.user.externalRole,
      currentRoleName: change.user.role?.name ?? null,
      newRoleName: change.roleKey,
    });
  });
  const roleChangeOutlook = computed(() => {
    const change = pendingChange.value;
    const outlook = roleChangeForecast.value;
    if (!change || !outlook) return null;
    const params = {
      type: change.user.externalRole ?? "",
      role: roleName(outlook.role),
    };
    return outlook.kind === "moves"
      ? t("admin.users.roleOutlook.moves", params)
      : t("admin.users.roleOutlook.kept", params);
  });

  /**
   * The member an account given Otro by hand still acts for: the role change
   * never clears the link, and the sync no longer does while that role is
   * kept, so the dialog offers to unlink it (ticked). Not on one's own
   * account (an Admin giving themself Otro could no longer unlink it), nor
   * when the next sign-in moves the role anyway, which relinks it by its
   * type.
   */
  const demotedMember = computed(() => {
    const change = pendingChange.value;
    if (!change || change.self || change.roleKey !== SYSTEM_ROLES.OTRO) {
      return null;
    }
    if (roleChangeForecast.value?.kind === "moves") return null;
    const memberId = change.user.memberId;
    if (!memberId) return null;
    const member = membersById.value.get(memberId);
    return member ? memberLabel(member) : null;
  });

  const confirmOpen = computed({
    get: () => pendingChange.value !== null,
    set: (open: boolean) => {
      if (!open) pendingChange.value = null;
    },
  });

  function selectRole(user: UserRow, roleId: unknown): void {
    if (typeof roleId !== "string" || roleId === user.roleId) return;
    if (ownAccountLocked(user)) {
      toast.add({ title: t("admin.users.selfLocked"), color: "warning" });
      selectResetKey.value += 1;
      return;
    }
    const option = roleOptions.value.find((role) => role.value === roleId);
    if (!option) return;
    if (option.disabled || roleLocked(user)) {
      toast.add({ title: t("admin.users.adminRoleLocked"), color: "warning" });
      selectResetKey.value += 1;
      return;
    }
    pendingChange.value = {
      userId: user.id,
      userName: displayName(user),
      roleId,
      roleName: option.label,
      self: isSelf(user),
      user,
      roleKey:
        rolesData.value?.data.find((role) => role.id === roleId)?.name ??
        option.label,
    };
  }

  /**
   * After an Admin changes their own role: reload what they may do and, if
   * this page no longer opens for them, leave it (every request would fail).
   */
  async function afterOwnRoleChange(): Promise<void> {
    await refreshMe();
    if (!can(PERMISSION_KEYS.USER_MANAGE_ROLES)) {
      await navigateTo(localePath("/"));
      return;
    }
    await refreshUsers();
  }

  async function confirmRoleChange(): Promise<void> {
    const change = pendingChange.value;
    if (!change) return;
    // Read before the dialog closes: it computes from pendingChange.
    const unlink = demotedMember.value !== null && unlinkOnDemote.value;
    pendingChange.value = null;
    changingUserId.value = change.userId;
    try {
      await api.send(`/api/admin/users/${change.userId}/role`, {
        method: "PUT",
        body: { roleId: change.roleId },
      });
      const message = t("admin.users.roleChanged", {
        user: change.userName,
        role: change.roleName,
      });
      toast.add({ title: message, color: "success", icon: "i-lucide-check" });
      if (unlink) {
        try {
          await api.send(`/api/admin/users/${change.userId}/member`, {
            method: "PUT",
            body: { memberId: null },
          });
          toast.add({
            title: t("admin.users.memberUnlinked", { user: change.userName }),
            color: "success",
            icon: "i-lucide-check",
          });
        } catch (error) {
          api.notifyError(error, "admin.users.memberLinkFailed");
        }
      }
      if (change.self) await afterOwnRoleChange();
      else await refreshUsers();
    } catch (error) {
      // The only conflict here: the last Admin giving up the role.
      if (change.self && api.errorStatus(error) === 409) {
        toast.add({
          title: t("admin.users.roleChangeFailed"),
          description: t("admin.users.lastAdmin"),
          color: "warning",
          icon: "i-lucide-shield-alert",
        });
      } else {
        api.notifyError(error, "admin.users.roleChangeFailed");
      }
    } finally {
      changingUserId.value = null;
    }
  }

  return {
    changingUserId,
    pendingChange,
    unlinkOnDemote,
    selectResetKey,
    roleChangeOutlook,
    demotedMember,
    confirmOpen,
    selectRole,
    confirmRoleChange,
  };
}
