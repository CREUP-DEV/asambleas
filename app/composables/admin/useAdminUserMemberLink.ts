import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import {
  ALL_PERMISSION_KEYS,
  PERMISSION_KEYS,
  type PermissionKey,
} from "~~/shared/constants/permissions";
import { memberLabel } from "~/utils/format";
import type { AdminUsersList } from "./useAdminUsersList";
import type { AdminRolePermissions } from "./useAdminUserPermissions";
import {
  LINK_PERMISSIONS,
  NO_MEMBER,
  displayName,
  type UserRow,
} from "./-users";

/** A member link waiting for its confirmation. */
export interface PendingMemberLink {
  userId: string;
  userName: string;
  memberId: string | null;
  memberName: string;
  /** The account as listed, to read its role and extra permissions. */
  user: UserRow;
}

/**
 * Linking an account to the member it acts for in «Usuarios», or unlinking
 * it: the pick, its confirmation (offering, ticked, the permissions to
 * present the account lacks, SEG-8) and PUT /api/admin/users/[id]/member.
 */
export function useAdminUserMemberLink(
  list: AdminUsersList,
  roles: AdminRolePermissions,
) {
  const {
    t,
    toast,
    api,
    isAdmin,
    can,
    refreshUsers,
    roleLocked,
    ownAccountLocked,
    membersById,
  } = list;
  const { loadRolePermissions, permissionsOfRole } = roles;

  const linkingUserId = ref<string | null>(null);
  const pendingLink = ref<PendingMemberLink | null>(null);
  const memberSelectKey = ref(0);
  /** «Darle también permiso…», ticked each time the dialog opens. */
  const grantOnLink = ref(true);
  watch(pendingLink, (value) => {
    if (value === null) memberSelectKey.value += 1;
    grantOnLink.value = true;
  });

  /**
   * The permissions to present that the account being linked lacks (neither
   * its role nor its extras give them) and that whoever links may grant:
   * offered with a ticked box in the link dialog. Empty while its role's
   * permissions load, when its extras are unknown (saving would guess them),
   * for an account whose permissions only an Admin changes, and on
   * unlinking.
   */
  const linkMissingPermissions = computed<PermissionKey[]>(() => {
    const link = pendingLink.value;
    if (!link?.memberId) return [];
    const user = link.user;
    if (user.extraPermissions === undefined || roleLocked(user)) return [];
    const fromRole = permissionsOfRole(user.role);
    if (fromRole === null) return [];
    const extras = user.extraPermissions;
    return LINK_PERMISSIONS.filter(
      (key) =>
        !fromRole.includes(key) &&
        !extras.includes(key) &&
        (isAdmin.value || can(key)),
    );
  });

  /** The box's label, naming what it adds. */
  const linkGrantLabel = computed(() => {
    const missing = linkMissingPermissions.value;
    if (missing.length > 1) return t("admin.users.memberLinkGrant.both");
    return missing[0] === PERMISSION_KEYS.DOCUMENT_CREATE
      ? t("admin.users.memberLinkGrant.document")
      : t("admin.users.memberLinkGrant.amendment");
  });

  const linkConfirmOpen = computed({
    get: () => pendingLink.value !== null,
    set: (open: boolean) => {
      if (!open) pendingLink.value = null;
    },
  });

  function selectMember(user: UserRow, value: unknown): void {
    if (typeof value !== "string" || ownAccountLocked(user)) return;
    const memberId = value === NO_MEMBER ? null : value;
    if (memberId === (user.memberId ?? null)) return;
    const member = memberId ? membersById.value.get(memberId) : null;
    if (memberId && !member) return;
    pendingLink.value = {
      userId: user.id,
      userName: displayName(user),
      memberId,
      memberName: member ? memberLabel(member) : "",
      user,
    };
    const role = user.role;
    if (memberId && role && role.name !== SYSTEM_ROLES.ADMIN) {
      void loadRolePermissions(role.id);
    }
  }

  async function confirmMemberLink(): Promise<void> {
    const change = pendingLink.value;
    if (!change) return;
    // Read before the dialog closes: it computes from pendingLink.
    const grant = grantOnLink.value ? [...linkMissingPermissions.value] : [];
    pendingLink.value = null;
    linkingUserId.value = change.userId;
    try {
      await api.send(`/api/admin/users/${change.userId}/member`, {
        method: "PUT",
        body: { memberId: change.memberId },
      });
      const message = change.memberId
        ? t("admin.users.memberLinked", {
            user: change.userName,
            member: change.memberName,
          })
        : t("admin.users.memberUnlinked", { user: change.userName });
      toast.add({ title: message, color: "success", icon: "i-lucide-check" });
    } catch (error) {
      api.notifyError(error, "admin.users.memberLinkFailed");
      linkingUserId.value = null;
      return;
    }
    if (grant.length > 0) {
      // The PUT sets the whole set: the extras it had stay.
      const stored = change.user.extraPermissions ?? [];
      const permissions = ALL_PERMISSION_KEYS.filter(
        (key) => stored.includes(key) || grant.includes(key),
      );
      try {
        await api.send(
          `/api/admin/users/${encodeURIComponent(change.userId)}/permissions`,
          { method: "PUT", body: { permissions } },
        );
      } catch (error) {
        api.notifyError(error, "admin.users.permissions.saveFailed");
      }
    }
    try {
      await refreshUsers();
    } finally {
      linkingUserId.value = null;
    }
  }

  return {
    linkingUserId,
    pendingLink,
    memberSelectKey,
    grantOnLink,
    linkMissingPermissions,
    linkGrantLabel,
    linkConfirmOpen,
    selectMember,
    confirmMemberLink,
  };
}
