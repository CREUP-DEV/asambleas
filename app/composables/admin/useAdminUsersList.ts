import type { Ref } from "vue";
import type { MemberDto, RolesDto } from "~~/shared/types/api";
import { roleLabelKey } from "~/utils/roleLabels";
import { formatDate, memberMenuItem } from "~/utils/format";
import type { AdminUsersFilters } from "./useAdminUsersFilters";
import {
  ACCESS_REVOKED_REASON_KEYS,
  ALL_ROLES,
  NO_MEMBER,
  isAdminRoleName,
  isLeadershipRoleName,
  isRevoked,
  type UserRow,
  type UserTableRow,
  type UsersResponse,
} from "./-users";

/**
 * What «Usuarios» takes from Nuxt, i18n and the account, read once at the
 * top of the page's setup, before it awaits its reads (as the page always
 * did), and handed to its composables.
 */
export function useAdminUsersContext() {
  const { t, te, locale } = useI18n();
  const toast = useToast();
  const api = useApi();
  const { me, isAdmin, can, impersonation, refresh: refreshMe } = useMe();
  const { startImpersonating } = useAuth();
  const localePath = useLocalePath();
  return {
    t,
    te,
    locale,
    toast,
    api,
    me,
    isAdmin,
    can,
    impersonation,
    refreshMe,
    startImpersonating,
    localePath,
  };
}

export type AdminUsersContext = ReturnType<typeof useAdminUsersContext>;

export interface AdminUsersListOptions {
  context: AdminUsersContext;
  filters: AdminUsersFilters;
  usersData: Readonly<Ref<UsersResponse | null | undefined>>;
  usersStatus: Readonly<Ref<string>>;
  refreshUsers: () => Promise<void>;
  rolesData: Readonly<Ref<RolesDto | null | undefined>>;
  membersData: Readonly<Ref<MemberDto[] | null | undefined>>;
}

/**
 * The list of «Usuarios» (app/pages/admin/usuarios.vue) once the page has
 * its three reads: the rows with their member, who may change what (only an
 * Admin gives or takes the Administrator, Secretaría and Presidencia roles,
 * and only an Admin changes their own account), the access of each account,
 * the pages, the role filter's items and the member options.
 * The dialogs read it (`useAdminUser*`), with the context it carries.
 */
export function useAdminUsersList(options: AdminUsersListOptions) {
  const { context, filters, usersData, usersStatus, rolesData, membersData } =
    options;
  const { t, te, locale, me, isAdmin } = context;

  const users = computed(() => usersData.value?.items ?? []);
  /** Where the list stands: the page on show and whether it has neighbours. */
  const pagination = computed(() =>
    usersData.value
      ? {
          page: filters.page.value,
          hasNextPage: usersData.value.nextCursor !== null,
          hasPreviousPage: filters.page.value > 1,
        }
      : undefined,
  );

  function nextPage(): void {
    filters.nextPage(usersData.value?.nextCursor);
  }
  const currentUserId = computed(() => me.value?.id ?? null);
  const loading = computed(
    () => usersStatus.value === "pending" && users.value.length === 0,
  );
  /**
   * The search field shows it is working from the first key typed (the
   * debounce has not fired yet) until the list for that text arrives.
   */
  const searching = computed(
    () =>
      filters.search.value.trim() !== filters.activeSearch.value ||
      (usersStatus.value === "pending" && filters.activeSearch.value !== ""),
  );

  function roleName(name: string): string {
    const key = roleLabelKey(name);
    return key ? t(key) : name;
  }

  /**
   * The roles to choose from. Only an Admin gives the Administrator role:
   * anyone else sees it disabled, with the reason.
   */
  const roleOptions = computed(() =>
    (rolesData.value?.data ?? []).map((role) => {
      const adminOnly = !isAdmin.value && isAdminRoleName(role.name);
      const leadership = !isAdmin.value && isLeadershipRoleName(role.name);
      return {
        label: roleName(role.name),
        value: role.id,
        disabled: adminOnly || leadership,
        description: adminOnly
          ? t("admin.users.adminRoleOnlyAdmins")
          : leadership
            ? t("admin.users.leadershipRoleOnlyAdmins")
            : undefined,
      };
    }),
  );

  /**
   * Only an Admin takes the Administrator role away from someone, and only an
   * Admin changes the role or extra permissions of the Secretaría and the
   * Presidencia.
   */
  function roleLocked(user: UserRow): boolean {
    return (
      !isAdmin.value &&
      (isAdminRoleName(user.role?.name) ||
        isLeadershipRoleName(user.role?.name))
    );
  }

  function isSelf(user: UserRow): boolean {
    return user.id === currentUserId.value;
  }

  /**
   * Only an Admin changes their own role, member link or extra permissions.
   */
  function ownAccountLocked(user: UserRow): boolean {
    return isSelf(user) && !isAdmin.value;
  }

  /** Why the controls of a row are locked, if they are. */
  function rowLockReason(user: UserRow): string | null {
    if (ownAccountLocked(user)) return t("admin.users.selfLocked");
    if (!isAdmin.value && isLeadershipRoleName(user.role?.name)) {
      return t("admin.users.leadershipLocked");
    }
    if (roleLocked(user)) return t("admin.users.adminRoleLocked");
    return null;
  }

  function formatDay(value: string | null): string {
    return value
      ? formatDate(value, { locale: locale.value, style: "medium" })
      : "";
  }

  // Access ---------------------------------------------------------------------

  /**
   * Why the role select of a row is locked: the row's own reason, or that
   * the account has no access (its role stays Invitado until the Intranet
   * gives access back; the server refuses the change too).
   */
  function roleLockReason(user: UserRow): string | null {
    return (
      rowLockReason(user) ??
      (isRevoked(user) ? t("admin.users.access.roleLocked") : null)
    );
  }

  /**
   * "Borrada en la Intranet el 6 nov 2026": why and since when the account
   * has no access. A reason this page does not know yet shows only the date.
   */
  function revokedDetail(user: UserRow): string {
    const date = formatDay(user.accessRevokedAt ?? null);
    const key = user.accessRevokedReason
      ? ACCESS_REVOKED_REASON_KEYS[user.accessRevokedReason]
      : undefined;
    return key && te(key)
      ? t("admin.users.access.revokedOn", { reason: t(key), date })
      : t("admin.users.access.since", { date });
  }

  /** «Todos los roles», then every role by the name it reads. */
  const roleFilterItems = computed(() => [
    { label: t("admin.users.roleFilter.all"), value: ALL_ROLES },
    ...(rolesData.value?.data ?? []).map((role) => ({
      label: roleName(role.name),
      value: role.id,
    })),
  ]);

  const membersById = computed(
    () => new Map((membersData.value ?? []).map((item) => [item.id, item])),
  );

  function memberOptionsFor(user: UserRow) {
    return [
      { label: t("admin.users.noMember"), value: NO_MEMBER },
      ...(membersData.value ?? [])
        .filter((item) => item.active || item.id === user.memberId)
        .map((item) => ({
          ...memberMenuItem(item),
          label: item.active
            ? item.acronym
            : t("admin.users.inactiveMember", { member: item.acronym }),
        })),
    ];
  }

  function memberValue(user: UserRow): string | undefined {
    if (user.memberId === undefined) return undefined;
    return user.memberId ?? NO_MEMBER;
  }

  const rows = computed<UserTableRow[]>(() =>
    users.value.map((user) => ({
      ...user,
      member: user.memberId
        ? (membersById.value.get(user.memberId) ?? null)
        : null,
    })),
  );

  return {
    ...context,
    refreshUsers: options.refreshUsers,
    rolesData,
    users,
    pagination,
    nextPage,
    previousPage: filters.previousPage,
    currentUserId,
    loading,
    searching,
    roleName,
    roleOptions,
    roleLocked,
    isSelf,
    ownAccountLocked,
    rowLockReason,
    formatDay,
    roleLockReason,
    revokedDetail,
    roleFilterItems,
    membersById,
    memberOptionsFor,
    memberValue,
    rows,
  };
}

export type AdminUsersList = ReturnType<typeof useAdminUsersList>;

/**
 * The account in the side panel of «Usuarios», by id: after a change the
 * list reloads and the panel shows the account as stored. It closes if the
 * account leaves the page (another filter or page). Read-only while an
 * Admin acts as another account (the server refuses).
 */
export function useAdminUserEdit(
  list: Pick<AdminUsersList, "rows" | "impersonation">,
  loadRolePermissions: (roleId: string) => Promise<void>,
) {
  const editUserId = ref<string | null>(null);
  const editTarget = computed(
    () => list.rows.value.find((row) => row.id === editUserId.value) ?? null,
  );
  const editOpen = computed({
    get: () => editTarget.value !== null,
    set: (open: boolean) => {
      if (!open) editUserId.value = null;
    },
  });

  function openEdit(user: UserRow): void {
    if (list.impersonation.value) return;
    editUserId.value = user.id;
    const role = user.role;
    if (role && !isAdminRoleName(role.name)) {
      void loadRolePermissions(role.id);
    }
  }

  return { editTarget, editOpen, openEdit };
}
