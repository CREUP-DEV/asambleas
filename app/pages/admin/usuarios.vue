<script setup lang="ts">
import type { TableColumn } from "@nuxt/ui";
import { createReusableTemplate } from "@vueuse/core";
import { PERMISSION_ICONS } from "~~/shared/constants/permissions";
import { IMPERSONATION_REASON_MAX_LENGTH } from "~~/shared/constants/activity";
import { IMPERSONATION_TTL_MINUTES } from "~~/shared/constants/security";
import { useAdminRolesFetch } from "~/composables/security/useAdminRolesFetch";
import {
  ALL_ROLES,
  accountName,
  displayName,
  isAdminRoleName,
  isRevoked,
  type UserTableRow,
  type UsersResponse,
} from "~/composables/admin/-users";
import { useAdminUsersFilters } from "~/composables/admin/useAdminUsersFilters";
import {
  useAdminUserEdit,
  useAdminUsersContext,
  useAdminUsersList,
} from "~/composables/admin/useAdminUsersList";
import { useAdminUserRoleChange } from "~/composables/admin/useAdminUserRoleChange";
import {
  useAdminRolePermissions,
  useAdminUserPermissions,
} from "~/composables/admin/useAdminUserPermissions";
import { useAdminUserMemberLink } from "~/composables/admin/useAdminUserMemberLink";
import { useAdminUserImpersonation } from "~/composables/admin/useAdminUserImpersonation";

/**
 * People who have signed in: their role, the member they act for and the
 * permissions given to them on top of their role. Opens with
 * `user:manage_roles` (Secretaría and Presidencia hold it). Only an Admin
 * gives or takes the Administrator role: for anyone else that option and
 * the role of an Admin are locked, with the reason next to them. Only an
 * Admin changes their own role, the member their own account acts for or
 * their own extra permissions: otherwise managing users would let anyone
 * give themselves every permission. For anyone else those controls of
 * their own row stay visible but disabled, with the reason under the role.
 * An Admin who gives up the Administrator role is warned first, and the
 * last Admin cannot (409). The server refuses all of these too
 * (PUT /api/admin/users/[id]/role, /member and /permissions).
 *
 * The list reads as text and fits the width: the account (its name, with
 * its university when the name leaves it out, and its email wrap, never
 * cut), its role with the extra permissions (listed on
 * hover), the member it acts for and the last sync, with the sign-up date
 * under it (from 2xl). Each row's "Editar" opens a side panel with its role,
 * its member and its extra permissions; each change is confirmed and saved on
 * its own. "Editar" is always in view: its column stays at the table's right
 * edge, and on a phone it sits under the email instead.
 * An Admin also gets, in the row's "⋯" menu, the person's activity (the
 * Admin-only /admin/actividad, filtered by them) and "Acceder como", which
 * asks for a reason and then reloads the app as that account (POST
 * /api/admin/users/[id]/impersonate). Never for oneself nor another Admin.
 * While an Admin acts as an account that may open this page, it is
 * read-only: the server refuses every change then.
 *
 * An account that lost access to the platform (the Intranet deleted it:
 * `accessRevokedAt`) shows "Sin acceso" under its name, with the reason and
 * the date, and never offers "Acceder como" (the server refuses it too).
 * The access filter (`?access=revoked`, so it can be linked) lists only
 * those accounts, and the role filter (`?role=<id>`) only those holding a
 * role; the server filters, since the list is paged.
 *
 * An address that came with another Google account shows a notice over the
 * list, with what to answer (AdminIdentityConflicts).
 *
 * The search runs as the person types (300 ms after the last key): the
 * field shows a spinner while it does, and a search that finds nobody says
 * so, with a button to clear it.
 *
 * The controller is the `useAdminUser*` composables of
 * app/composables/admin/ (ARQ-13), called in this order: the list's
 * filters before the page awaits its three reads, the rest after.
 */
definePageMeta({
  middleware: ["admin"],
  adminAccess: ["user:manage_roles"],
});

const context = useAdminUsersContext();
const { t, isAdmin, impersonation } = context;

useHead({ title: () => t("admin.users.title") });

const filters = useAdminUsersFilters();
const {
  accessFilter,
  roleFilter,
  search,
  activeSearch,
  clearSearch,
  accessFilterItems,
  selectAccessFilter,
  selectRoleFilter,
  showAllRoles,
  showAllAccounts,
} = filters;

const {
  data: usersData,
  status: usersStatus,
  error: usersError,
  refresh: refreshUsers,
} = await useReadFetch<UsersResponse>("/api/admin/users", {
  key: "admin-users",
  query: filters.usersQuery,
});

const { data: rolesData } = await useAdminRolesFetch();

// Every member, inactive ones too, so a link to one still shows (the
// list's shared key, ARQ-23).
const { data: membersData } = await useMembers("all");

const list = useAdminUsersList({
  context,
  filters,
  usersData,
  usersStatus,
  refreshUsers,
  rolesData,
  membersData,
});
const {
  pagination,
  nextPage,
  previousPage,
  currentUserId,
  loading,
  searching,
  roleName,
  roleOptions,
  roleLocked,
  ownAccountLocked,
  formatDay,
  roleLockReason,
  revokedDetail,
  roleFilterItems,
  memberOptionsFor,
  memberValue,
  rows,
} = list;

/**
 * Shown from a width on (`shownFromWidth`, app/utils/tableColumns.ts): a
 * phone keeps the account (with "Editar" under the email) and the role; sm
 * adds the actions, lg the member, 2xl the last sync.
 */
const fromWidth = shownFromWidth;

const columns = computed<TableColumn<UserTableRow>[]>(() => [
  { accessorKey: "name", header: t("admin.users.user") },
  { id: "role", header: t("admin.users.role") },
  { id: "member", header: t("admin.users.actsFor"), meta: fromWidth("lg") },
  {
    accessorKey: "lastRoleSyncAt",
    header: t("admin.users.lastSync"),
    meta: fromWidth("2xl"),
  },
  {
    id: "actions",
    header: t("admin.users.actions"),
    meta: fromWidth("sm"),
  },
]);

/**
 * "Acciones" stays at the right edge of the table's box while the rest
 * scrolls sideways, so "Editar" is in view at any laptop width. One pinned
 * column only: Nuxt UI places a pinned cell by TanStack's column sizes, not
 * by its real width, which is right only for the column at the edge.
 */
const columnPinning = { left: [], right: ["actions"] };

/** "Editar" and "⋯": in their column from sm, under the email below it. */
const [DefineRowActions, ReuseRowActions] = createReusableTemplate<{
  user: UserTableRow;
}>();

const {
  changingUserId,
  pendingChange,
  unlinkOnDemote,
  selectResetKey,
  roleChangeOutlook,
  demotedMember,
  confirmOpen,
  selectRole,
  confirmRoleChange,
} = useAdminUserRoleChange(list);

const rolePermissions = useAdminRolePermissions(context.api);

const {
  linkingUserId,
  pendingLink,
  memberSelectKey,
  grantOnLink,
  linkMissingPermissions,
  linkGrantLabel,
  linkConfirmOpen,
  selectMember,
  confirmMemberLink,
} = useAdminUserMemberLink(list, rolePermissions);

const {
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
} = useAdminUserPermissions(list, rolePermissions);

const {
  impersonationTarget,
  impersonationReason,
  impersonationStarting,
  impersonationReasonError,
  impersonationOpen,
  impersonationContent,
  impersonationReasonReady,
  confirmImpersonation,
  rowMenu,
} = useAdminUserImpersonation(list);

const { editTarget, editOpen, openEdit } = useAdminUserEdit(
  list,
  rolePermissions.loadRolePermissions,
);
</script>

<template>
  <UDashboardPanel id="admin-users">
    <template #header>
      <UDashboardNavbar :title="t('admin.users.title')">
        <template #toggle>
          <ShellNavbarToggle />
        </template>
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #right>
          <UButton
            icon="i-lucide-refresh-cw"
            color="neutral"
            variant="ghost"
            :loading="usersStatus === 'pending'"
            :aria-label="t('admin.refresh')"
            @click="refreshUsers()"
          />
        </template>
      </UDashboardNavbar>
      <ShellBreadcrumbs />

      <!-- On a phone: the search on its own row, both selects sharing the
           next one (M-104). -->
      <UDashboardToolbar :ui="{ left: 'max-sm:w-full' }">
        <template #left>
          <div class="flex flex-wrap items-center gap-2 py-2 max-sm:w-full">
            <UInput
              v-model="search"
              type="search"
              icon="i-lucide-search"
              :placeholder="t('admin.users.search')"
              :aria-label="t('admin.users.search')"
              :loading="searching"
              class="w-full sm:w-64"
              data-testid="users-search"
            />
            <span class="sr-only" role="status">
              {{ searching ? t("admin.users.searching") : "" }}
            </span>
            <div class="flex w-full gap-2 sm:contents">
              <USelect
                :model-value="accessFilter"
                :items="accessFilterItems"
                icon="i-lucide-filter"
                :aria-label="t('admin.users.access.filterLabel')"
                :ui="{ content: 'min-w-fit' }"
                class="min-w-0 flex-1 sm:w-52 sm:flex-none"
                @update:model-value="selectAccessFilter"
              />
              <USelect
                :model-value="roleFilter"
                :items="roleFilterItems"
                icon="i-lucide-shield"
                :aria-label="t('admin.users.roleFilter.label')"
                :ui="{ content: 'min-w-fit' }"
                class="min-w-0 flex-1 sm:w-56 sm:flex-none"
                @update:model-value="selectRoleFilter"
              />
            </div>
          </div>
        </template>
      </UDashboardToolbar>
    </template>

    <template #body>
      <p class="text-muted text-sm">{{ t("admin.users.description") }}</p>
      <p
        v-if="accessFilter === 'revoked'"
        class="text-muted flex items-start gap-1.5 text-sm"
      >
        <UIcon
          name="i-lucide-user-x"
          class="mt-0.5 size-4 shrink-0"
          aria-hidden="true"
        />
        <span>{{ t("admin.users.access.filterHelp") }}</span>
      </p>
      <UAlert
        v-if="impersonation"
        color="warning"
        variant="subtle"
        icon="i-lucide-lock"
        :title="t('admin.impersonationReadOnly')"
      />

      <AdminIdentityConflicts
        :disabled="impersonation !== null"
        :reload="refreshUsers"
      />

      <DefineRowActions v-slot="{ user }">
        <div class="flex items-center gap-1">
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            icon="i-lucide-pencil"
            class="whitespace-nowrap"
            :label="t('admin.users.editAction')"
            :aria-label="t('admin.users.editFor', { user: displayName(user) })"
            :disabled="impersonation !== null"
            @click="openEdit(user)"
          />
          <!-- The activity log and acting as someone are Admin-only. -->
          <UDropdownMenu
            v-if="isAdmin"
            :items="rowMenu(user)"
            :content="{ align: 'end' }"
          >
            <UButton
              color="neutral"
              variant="ghost"
              size="sm"
              icon="i-lucide-ellipsis"
              :aria-label="
                t('admin.users.moreActionsFor', { user: displayName(user) })
              "
            />
          </UDropdownMenu>
        </div>
      </DefineRowActions>

      <!-- The table, unless loading failed (said here: a comment between
           v-if and v-else breaks hydration). Below lg it takes its full
           height and the panel scrolls: shrunk into the box under the
           filters it showed a row or none on a phone. From lg it scrolls in
           its own box under a header that stays (z-2: above the pinned
           cells, also z-1), and "Acciones" stays at its right edge. -->
      <UAlert
        v-if="usersError"
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        :title="t('admin.loadFailed')"
        :actions="[
          {
            label: t('admin.retry'),
            color: 'error',
            variant: 'outline',
            onClick: () => refreshUsers(),
          },
        ]"
      />
      <UTable
        v-else
        sticky
        :data="rows"
        :columns="columns"
        :column-pinning="columnPinning"
        :loading="loading"
        :aria-label="t('admin.users.title')"
        class="border-default rounded-lg border max-lg:shrink-0"
        :ui="{
          thead: 'bg-default z-2',
          th: 'max-sm:px-2 data-[pinned=right]:bg-default',
          td: 'max-sm:px-2 align-middle whitespace-normal data-[pinned=right]:bg-default',
        }"
      >
        <template #name-cell="{ row }">
          <div class="flex max-w-md min-w-0 items-center gap-3 sm:min-w-48">
            <CommonAccountAvatar
              :src="row.original.image"
              :alt="displayName(row.original)"
              :text="row.original.avatarText"
              :online="row.original.online"
            />
            <div class="min-w-0">
              <!-- The whole name and email, on as many lines as they need. -->
              <p class="text-highlighted font-medium break-words">
                {{ accountName(row.original) }}
                <UBadge
                  v-if="row.original.id === currentUserId"
                  :label="t('admin.users.you')"
                  color="neutral"
                  variant="outline"
                  size="md"
                  class="ms-1"
                />
              </p>
              <p class="text-muted text-xs break-all">
                {{ row.original.email }}
              </p>
              <p
                v-if="isRevoked(row.original)"
                class="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5"
              >
                <UBadge
                  :label="t('admin.users.access.revoked')"
                  color="error"
                  variant="subtle"
                  size="md"
                  icon="i-lucide-user-x"
                />
                <span class="text-muted text-xs">
                  {{ revokedDetail(row.original) }}
                </span>
              </p>
              <!-- A phone has no room for the actions column. -->
              <div class="mt-2 sm:hidden">
                <ReuseRowActions :user="row.original" />
              </div>
            </div>
          </div>
        </template>

        <template #role-cell="{ row }">
          <div class="flex flex-wrap items-center gap-1.5">
            <!-- Wraps: «Comisión Ejecutiva Ampliada (CEA)» on one line
                 pushed "Editar" out of a laptop's box. -->
            <span class="text-sm">
              {{
                row.original.role
                  ? roleName(row.original.role.name)
                  : t("admin.users.noRole")
              }}
            </span>
            <!-- Hover or focus lists the extras; a click opens the panel.
                 A tooltip is one line tall (h-6) by default: the list
                 needs its own height or it spills out of the box. -->
            <UTooltip
              v-if="extraCount(row.original) > 0"
              :content="{ side: 'bottom', align: 'start' }"
              :ui="{ content: 'h-auto py-1.5' }"
            >
              <UButton
                color="neutral"
                variant="outline"
                size="xs"
                icon="i-lucide-plus"
                class="whitespace-nowrap"
                :label="
                  t(
                    'admin.users.permissions.extraCount',
                    { count: extraCount(row.original) },
                    extraCount(row.original),
                  )
                "
                :aria-label="
                  t('admin.users.permissions.listFor', {
                    user: displayName(row.original),
                    list: extraLabels(row.original).join(', '),
                  })
                "
                :disabled="impersonation !== null"
                @click="openEdit(row.original)"
              />
              <template #content>
                <ul class="space-y-0.5 py-0.5 text-xs">
                  <li
                    v-for="key in extraKeys(row.original)"
                    :key="key"
                    class="flex items-center gap-1.5"
                  >
                    <UIcon
                      :name="PERMISSION_ICONS[key]"
                      class="size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{{ permissionLabel(key) }}</span>
                  </li>
                </ul>
              </template>
            </UTooltip>
          </div>
        </template>

        <template #member-cell="{ row }">
          <div class="max-w-80 min-w-40 space-y-1">
            <div
              v-if="row.original.member"
              class="flex flex-wrap items-center gap-1.5"
            >
              <CommonMemberBadge :member="row.original.member" show-name wrap />
              <UBadge
                v-if="!row.original.member.active"
                color="neutral"
                variant="outline"
                size="md"
                :label="t('admin.members.inactive')"
              />
            </div>
            <span v-else-if="row.original.memberId" class="text-dimmed">
              {{ t("admin.none") }}
            </span>
            <span v-else class="text-dimmed text-sm">
              {{ t("admin.users.noMember") }}
            </span>
            <p
              v-if="row.original.externalInitials || row.original.externalRole"
              class="text-muted text-xs"
            >
              {{
                t("admin.users.intranetInfo", {
                  initials: row.original.externalInitials ?? t("admin.none"),
                  role: row.original.externalRole ?? t("admin.none"),
                })
              }}
            </p>
          </div>
        </template>

        <template #lastRoleSyncAt-cell="{ row }">
          <div class="text-sm whitespace-nowrap">
            <p v-if="row.original.lastRoleSyncAt" class="text-muted">
              {{ formatDay(row.original.lastRoleSyncAt) }}
            </p>
            <p v-else class="text-dimmed">
              {{ t("admin.users.neverSynced") }}
            </p>
            <p class="text-dimmed text-xs">
              {{
                t("admin.users.registeredOn", {
                  date: formatDay(row.original.createdAt),
                })
              }}
            </p>
          </div>
        </template>

        <template #actions-cell="{ row }">
          <ReuseRowActions :user="row.original" />
        </template>

        <template #empty>
          <CommonEmptyState
            v-if="roleFilter !== ALL_ROLES && !activeSearch"
            icon="i-lucide-shield-off"
            :title="t('admin.users.roleFilter.none')"
          >
            <template #action>
              <UButton
                color="neutral"
                variant="outline"
                icon="i-lucide-filter-x"
                @click="showAllRoles"
              >
                {{ t("admin.users.roleFilter.showAll") }}
              </UButton>
            </template>
          </CommonEmptyState>
          <CommonEmptyState
            v-else-if="accessFilter !== 'all' && !activeSearch"
            icon="i-lucide-user-check"
            :title="
              accessFilter === 'revoked'
                ? t('admin.users.access.noneRevoked')
                : t('admin.users.access.noneExtra')
            "
          >
            <template #action>
              <UButton
                color="neutral"
                variant="outline"
                icon="i-lucide-filter-x"
                @click="showAllAccounts"
              >
                {{ t("admin.users.access.showAll") }}
              </UButton>
            </template>
          </CommonEmptyState>
          <CommonEmptyState
            v-else-if="activeSearch"
            icon="i-lucide-search-x"
            :title="t('admin.users.noResults', { search: activeSearch })"
            :description="t('admin.users.noResultsHelp')"
            data-testid="users-no-results"
          >
            <template #action>
              <UButton
                color="neutral"
                variant="outline"
                icon="i-lucide-x"
                @click="clearSearch"
              >
                {{ t("admin.users.clearSearch") }}
              </UButton>
            </template>
          </CommonEmptyState>
          <CommonEmptyState
            v-else
            icon="i-lucide-users"
            :title="t('admin.users.noUsers')"
          />
        </template>
      </UTable>

      <nav
        v-if="
          pagination && (pagination.hasNextPage || pagination.hasPreviousPage)
        "
        class="flex items-center justify-between gap-3"
        :aria-label="t('admin.pagination')"
      >
        <p class="text-muted text-sm">
          {{ t("admin.users.page", { page: pagination.page }) }}
        </p>
        <div class="flex gap-2">
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-chevron-left"
            :disabled="!pagination.hasPreviousPage"
            @click="previousPage"
          >
            {{ t("admin.previous") }}
          </UButton>
          <UButton
            color="neutral"
            variant="outline"
            trailing-icon="i-lucide-chevron-right"
            :disabled="!pagination.hasNextPage"
            @click="nextPage"
          >
            {{ t("admin.next") }}
          </UButton>
        </div>
      </nav>

      <!-- One account: its role, its member and its extra permissions. Each
           change is confirmed (and saved) on its own, in the dialogs below. -->
      <USlideover
        v-model:open="editOpen"
        :title="
          editTarget
            ? t('admin.users.editFor', { user: displayName(editTarget) })
            : ''
        "
        :description="t('admin.users.editingHelp')"
      >
        <template #body>
          <div v-if="editTarget" class="space-y-6">
            <div class="flex items-start gap-3">
              <CommonAccountAvatar
                :src="editTarget.image"
                :alt="displayName(editTarget)"
                :text="editTarget.avatarText"
                size="md"
              />
              <div class="min-w-0 space-y-0.5 text-sm">
                <p class="text-highlighted font-medium break-words">
                  {{ accountName(editTarget) }}
                </p>
                <p class="text-muted break-all">{{ editTarget.email }}</p>
                <p
                  v-if="editTarget.externalInitials || editTarget.externalRole"
                  class="text-muted"
                >
                  {{
                    t("admin.users.intranetInfo", {
                      initials: editTarget.externalInitials ?? t("admin.none"),
                      role: editTarget.externalRole ?? t("admin.none"),
                    })
                  }}
                </p>
                <UBadge
                  v-if="isRevoked(editTarget)"
                  :label="t('admin.users.access.revoked')"
                  color="error"
                  variant="subtle"
                  size="md"
                  icon="i-lucide-user-x"
                  class="mt-1"
                />
              </div>
            </div>

            <UFormField
              :label="t('admin.users.role')"
              :help="roleLockReason(editTarget) ?? undefined"
            >
              <USelect
                :key="`${editTarget.id}-${selectResetKey}`"
                :model-value="editTarget.roleId ?? undefined"
                :items="roleOptions"
                :loading="changingUserId === editTarget.id"
                :disabled="
                  ownAccountLocked(editTarget) ||
                  roleLocked(editTarget) ||
                  isRevoked(editTarget) ||
                  changingUserId !== null
                "
                :placeholder="t('admin.users.noRole')"
                :aria-label="
                  t('admin.users.roleFor', { user: displayName(editTarget) })
                "
                class="w-full"
                @update:model-value="
                  (value: unknown) => selectRole(editTarget!, value)
                "
              />
            </UFormField>

            <UFormField :label="t('admin.users.actsFor')">
              <USelectMenu
                :key="`${editTarget.id}-${memberSelectKey}`"
                :model-value="memberValue(editTarget)"
                :items="memberOptionsFor(editTarget)"
                value-key="value"
                :ui="MEMBER_MENU_UI"
                :filter-fields="MEMBER_MENU_FILTER_FIELDS"
                :loading="linkingUserId === editTarget.id"
                :disabled="
                  linkingUserId !== null || ownAccountLocked(editTarget)
                "
                :placeholder="t('admin.users.chooseMember')"
                :search-input="labelledSearch(t('admin.users.searchMember'))"
                :aria-label="
                  t('admin.users.memberFor', { user: displayName(editTarget) })
                "
                class="w-full"
                @update:model-value="
                  (value: unknown) => selectMember(editTarget!, value)
                "
              />
            </UFormField>

            <section aria-labelledby="user-edit-extras" class="space-y-2">
              <h3
                id="user-edit-extras"
                class="text-highlighted text-sm font-medium"
              >
                {{ t("admin.users.permissions.extraTitle") }}
              </h3>
              <p
                v-if="isAdminRoleName(editTarget.role?.name)"
                class="text-muted text-sm"
              >
                {{ t("admin.users.permissions.allByRole") }}
              </p>
              <ul v-else-if="extraCount(editTarget) > 0" class="space-y-1">
                <li
                  v-for="key in extraKeys(editTarget)"
                  :key="key"
                  class="flex items-center gap-1.5 text-sm"
                >
                  <UIcon
                    :name="PERMISSION_ICONS[key]"
                    class="text-dimmed size-4 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{{ permissionLabel(key) }}</span>
                </li>
              </ul>
              <p v-else class="text-muted text-sm">
                {{ t("admin.users.permissions.summary", 0) }}
              </p>
              <!-- An Admin already has every permission: shown only to clear
                   grants stored before they became Admin. -->
              <UButton
                v-if="
                  !isAdminRoleName(editTarget.role?.name) ||
                  (editTarget.extraPermissions?.length ?? 0) > 0
                "
                color="neutral"
                variant="outline"
                size="sm"
                icon="i-lucide-key-round"
                :label="t('admin.users.permissions.change')"
                :aria-label="
                  t('admin.users.permissions.buttonFor', {
                    user: displayName(editTarget),
                  })
                "
                :disabled="
                  ownAccountLocked(editTarget) ||
                  roleLocked(editTarget) ||
                  changingUserId !== null ||
                  linkingUserId !== null
                "
                @click="openPermissions(editTarget)"
              />
            </section>
          </div>
        </template>
      </USlideover>

      <UModal
        v-model:open="confirmOpen"
        :title="t('admin.users.confirmRoleChange')"
      >
        <template #body>
          <div v-if="pendingChange" class="space-y-3">
            <p class="text-sm">
              {{
                t("admin.users.confirmRoleChangeMessage", {
                  user: pendingChange.userName,
                  role: pendingChange.roleName,
                })
              }}
            </p>
            <UAlert
              v-if="pendingChange.self"
              color="warning"
              variant="subtle"
              icon="i-lucide-shield-alert"
              :title="t('admin.users.ownAdminRoleWarningTitle')"
              :description="
                t('admin.users.ownAdminRoleWarning', {
                  role: pendingChange.roleName,
                })
              "
            />
            <p
              v-if="roleChangeOutlook"
              class="text-muted text-sm"
              data-testid="role-outlook"
            >
              {{ roleChangeOutlook }}
            </p>
            <UCheckbox
              v-if="demotedMember"
              v-model="unlinkOnDemote"
              :label="
                t('admin.users.unlinkOnDemote', { member: demotedMember })
              "
            />
          </div>
        </template>
        <template #footer>
          <div class="flex w-full flex-wrap justify-end gap-2">
            <UButton
              color="neutral"
              variant="ghost"
              @click="pendingChange = null"
            >
              {{ t("admin.cancel") }}
            </UButton>
            <UButton
              :color="pendingChange?.self ? 'warning' : 'primary'"
              @click="confirmRoleChange"
            >
              {{ t("admin.confirm") }}
            </UButton>
          </div>
        </template>
      </UModal>

      <UModal
        v-model:open="permissionsOpen"
        :title="
          t('admin.users.permissions.title', {
            user: permissionsTarget ? displayName(permissionsTarget) : '',
          })
        "
        :description="t('admin.users.permissions.description')"
        :dismissible="!permissionsSaving"
        :ui="{ content: 'sm:max-w-xl' }"
      >
        <template #body>
          <div v-if="permissionsTarget" class="space-y-5">
            <UAlert
              v-if="extrasUnknown"
              color="warning"
              variant="subtle"
              icon="i-lucide-triangle-alert"
              :title="t('admin.users.permissions.unknownExtras')"
            />

            <UAlert
              v-if="targetIsAdmin"
              color="neutral"
              variant="subtle"
              icon="i-lucide-shield-check"
              :title="t('admin.users.permissions.allByRole')"
            />

            <div
              v-else-if="targetRoleState === 'loading'"
              class="space-y-2"
              role="status"
            >
              <span class="sr-only">{{
                t("admin.users.permissions.loading")
              }}</span>
              <USkeleton
                v-for="n in 4"
                :key="n"
                aria-hidden="true"
                class="h-8 w-full"
              />
            </div>

            <UAlert
              v-else-if="targetRoleState === 'failed'"
              color="error"
              variant="subtle"
              icon="i-lucide-circle-alert"
              :title="t('admin.users.permissions.loadFailed')"
              :actions="[
                {
                  label: t('admin.retry'),
                  color: 'error',
                  variant: 'outline',
                  onClick: retryRolePermissions,
                },
              ]"
            />

            <template v-else>
              <section
                class="space-y-2"
                aria-labelledby="user-permissions-role"
              >
                <h3
                  id="user-permissions-role"
                  class="text-highlighted text-sm font-semibold"
                >
                  {{
                    permissionsTarget.role
                      ? t("admin.users.permissions.fromRole", {
                          role: roleName(permissionsTarget.role.name),
                        })
                      : t("admin.users.permissions.noRoleTitle")
                  }}
                </h3>
                <p v-if="!permissionsTarget.role" class="text-muted text-sm">
                  {{ t("admin.users.permissions.noRole") }}
                </p>
                <p
                  v-else-if="includedByRole.length === 0"
                  class="text-muted text-sm"
                >
                  {{ t("admin.users.permissions.fromRoleNone") }}
                </p>
                <ul v-else class="space-y-1.5">
                  <li
                    v-for="key in includedByRole"
                    :key="key"
                    class="flex items-start gap-2 text-sm"
                  >
                    <UIcon
                      :name="PERMISSION_ICONS[key]"
                      class="text-dimmed mt-0.5 size-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{{ permissionLabel(key) }}</span>
                  </li>
                </ul>
              </section>

              <section
                class="space-y-3"
                aria-labelledby="user-permissions-extra"
              >
                <div class="space-y-0.5">
                  <h3
                    id="user-permissions-extra"
                    class="text-highlighted text-sm font-semibold"
                  >
                    {{ t("admin.users.permissions.extraTitle") }}
                  </h3>
                  <p class="text-muted text-sm">
                    {{ t("admin.users.permissions.extraHelp") }}
                  </p>
                </div>
                <p v-if="grantable.length === 0" class="text-muted text-sm">
                  {{ t("admin.users.permissions.noneLeft") }}
                </p>
                <ul
                  v-else
                  class="border-default divide-default divide-y rounded-lg border"
                >
                  <!-- The help sits inside the label, so the whole row
                       toggles, not only the switch and its name (M-106,
                       E-118). -->
                  <li
                    v-for="key in grantable"
                    :key="key"
                    class="hover:bg-elevated/50 px-3 py-2.5"
                  >
                    <USwitch
                      :model-value="permissionsDraft.has(key)"
                      :label="permissionLabel(key)"
                      :disabled="permissionsSaving || extrasUnknown"
                      :ui="permissionSwitchUi"
                      @update:model-value="
                        (value: boolean) => toggleExtra(key, value)
                      "
                    >
                      <template #label>
                        <span class="block">{{ permissionLabel(key) }}</span>
                        <span
                          v-if="permissionHelp(key)"
                          class="text-muted block text-sm font-normal"
                        >
                          {{ permissionHelp(key) }}
                        </span>
                      </template>
                    </USwitch>
                  </li>
                </ul>
              </section>
            </template>

            <!-- Grants that add nothing now, so they can be found and removed. -->
            <section
              v-if="targetRoleState === 'ready' && redundantGrants.length > 0"
              class="space-y-3"
              aria-labelledby="user-permissions-redundant"
            >
              <div class="space-y-0.5">
                <h3
                  id="user-permissions-redundant"
                  class="text-highlighted text-sm font-semibold"
                >
                  {{ t("admin.users.permissions.redundantTitle") }}
                </h3>
                <p class="text-muted text-sm">
                  {{ t("admin.users.permissions.redundantHelp") }}
                </p>
              </div>
              <ul
                class="border-default divide-default divide-y rounded-lg border"
              >
                <li
                  v-for="key in redundantGrants"
                  :key="key"
                  class="hover:bg-elevated/50 px-3 py-2.5"
                >
                  <USwitch
                    :model-value="permissionsDraft.has(key)"
                    :label="permissionLabel(key)"
                    :disabled="permissionsSaving || extrasUnknown"
                    :ui="permissionSwitchUi"
                    @update:model-value="
                      (value: boolean) => toggleExtra(key, value)
                    "
                  >
                    <template #label>
                      <span class="block">{{ permissionLabel(key) }}</span>
                      <span class="text-muted block text-sm font-normal">
                        {{ t("admin.users.permissions.coveredByRole") }}
                      </span>
                    </template>
                  </USwitch>
                </li>
              </ul>
            </section>
          </div>
        </template>
        <template #footer>
          <div class="flex w-full flex-wrap items-center justify-between gap-2">
            <p
              class="text-muted text-sm"
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              <template
                v-if="
                  !targetIsAdmin &&
                  !extrasUnknown &&
                  targetRoleState === 'ready'
                "
              >
                {{
                  t(
                    "admin.users.permissions.summary",
                    { count: draftExtraCount },
                    draftExtraCount,
                  )
                }}
              </template>
            </p>
            <div class="flex gap-2">
              <UButton
                color="neutral"
                variant="ghost"
                :disabled="permissionsSaving"
                @click="permissionsOpen = false"
              >
                {{ t("admin.cancel") }}
              </UButton>
              <UButton
                v-if="!targetIsAdmin || redundantGrants.length > 0"
                color="primary"
                icon="i-lucide-save"
                :loading="permissionsSaving"
                :disabled="!permissionsChanged || extrasUnknown"
                @click="savePermissions"
              >
                {{ t("admin.save") }}
              </UButton>
            </div>
          </div>
        </template>
      </UModal>

      <UModal
        v-model:open="impersonationOpen"
        :content="impersonationContent"
        :title="
          t('admin.users.impersonation.title', {
            user: impersonationTarget ? displayName(impersonationTarget) : '',
          })
        "
        :description="
          t('admin.users.impersonation.description', {
            user: impersonationTarget ? displayName(impersonationTarget) : '',
          })
        "
        :dismissible="!impersonationStarting"
      >
        <template #body>
          <form
            v-if="impersonationTarget"
            id="impersonation-form"
            class="space-y-4"
            @submit.prevent="confirmImpersonation"
          >
            <ul class="space-y-2 text-sm">
              <li class="flex items-start gap-2">
                <UIcon
                  name="i-lucide-timer"
                  class="text-muted mt-0.5 size-4 shrink-0"
                  aria-hidden="true"
                />
                <span>
                  {{
                    t("admin.users.impersonation.timeLimit", {
                      minutes: IMPERSONATION_TTL_MINUTES,
                    })
                  }}
                </span>
              </li>
              <li class="flex items-start gap-2">
                <UIcon
                  name="i-lucide-scroll-text"
                  class="text-muted mt-0.5 size-4 shrink-0"
                  aria-hidden="true"
                />
                <span>
                  {{
                    t("admin.users.impersonation.recorded", {
                      user: displayName(impersonationTarget),
                    })
                  }}
                </span>
              </li>
              <li class="flex items-start gap-2">
                <UIcon
                  name="i-lucide-lock"
                  class="text-muted mt-0.5 size-4 shrink-0"
                  aria-hidden="true"
                />
                <span>{{ t("admin.users.impersonation.readOnly") }}</span>
              </li>
            </ul>
            <UFormField
              :label="t('admin.users.impersonation.reason')"
              :help="
                t('admin.users.impersonation.reasonHelp', {
                  user: displayName(impersonationTarget),
                })
              "
              :hint="
                t('admin.users.impersonation.reasonCount', {
                  count: impersonationReason.length,
                  max: IMPERSONATION_REASON_MAX_LENGTH,
                })
              "
              :error="impersonationReasonError"
              name="reason"
              required
            >
              <UInput
                v-model="impersonationReason"
                :maxlength="IMPERSONATION_REASON_MAX_LENGTH"
                :disabled="impersonationStarting"
                autocomplete="off"
                required
                class="w-full"
              />
            </UFormField>
          </form>
        </template>
        <template #footer>
          <div class="flex w-full flex-wrap justify-end gap-2">
            <UButton
              color="neutral"
              variant="ghost"
              :disabled="impersonationStarting"
              @click="impersonationOpen = false"
            >
              {{ t("admin.cancel") }}
            </UButton>
            <UButton
              type="submit"
              form="impersonation-form"
              color="warning"
              icon="i-lucide-venetian-mask"
              :loading="impersonationStarting"
              :disabled="!impersonationReasonReady"
            >
              {{ t("admin.users.impersonation.confirm") }}
            </UButton>
          </div>
        </template>
      </UModal>

      <UModal
        v-model:open="linkConfirmOpen"
        :title="t('admin.users.confirmMemberLink')"
      >
        <template #body>
          <div v-if="pendingLink" class="space-y-3">
            <p class="text-sm">
              {{
                pendingLink.memberId
                  ? t("admin.users.confirmMemberLinkMessage", {
                      user: pendingLink.userName,
                      member: pendingLink.memberName,
                    })
                  : t("admin.users.confirmMemberUnlinkMessage", {
                      user: pendingLink.userName,
                    })
              }}
            </p>
            <UCheckbox
              v-if="linkMissingPermissions.length > 0"
              v-model="grantOnLink"
              :label="linkGrantLabel"
            />
          </div>
        </template>
        <template #footer>
          <div class="flex w-full flex-wrap justify-end gap-2">
            <UButton
              color="neutral"
              variant="ghost"
              @click="pendingLink = null"
            >
              {{ t("admin.cancel") }}
            </UButton>
            <UButton color="primary" @click="confirmMemberLink">
              {{ t("admin.confirm") }}
            </UButton>
          </div>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
