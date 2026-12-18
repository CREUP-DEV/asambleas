import { focusFirstInvalidField } from "~/utils/formErrors";
import { useMenuDialogFocus } from "~/composables/accessibility/useMenuDialogFocus";
import type { AdminUsersList } from "./useAdminUsersList";
import { isAdminRoleName, isRevoked, type UserRow } from "./-users";

/**
 * The Admin's «⋯» menu of a row in «Usuarios»: the person's activity (the
 * Admin-only /admin/actividad, filtered by them) and «Acceder como», which
 * asks for a reason and then reloads the app as that account (POST
 * /api/admin/users/[id]/impersonate). Never for oneself, another Admin or an
 * account without access.
 */
export function useAdminUserImpersonation(list: AdminUsersList) {
  const {
    t,
    api,
    isAdmin,
    impersonation,
    startImpersonating,
    localePath,
    refreshUsers,
    isSelf,
  } = list;

  /** The Admin-only activity log, filtered by this person. */
  function activityLink(user: UserRow) {
    return localePath({ path: "/admin/actividad", query: { user: user.id } });
  }

  /**
   * Only an Admin acts as someone else: never as itself, another Admin or an
   * account without access to the platform.
   */
  function canImpersonate(user: UserRow): boolean {
    return (
      isAdmin.value &&
      !impersonation.value &&
      !isSelf(user) &&
      !isAdminRoleName(user.role?.name) &&
      !isRevoked(user)
    );
  }

  const impersonationTarget = ref<UserRow | null>(null);
  const impersonationReason = ref("");
  const impersonationStarting = ref(false);
  const impersonationReasonError = ref<string | undefined>(undefined);

  const impersonationOpen = computed({
    get: () => impersonationTarget.value !== null,
    set: (open: boolean) => {
      if (!open && !impersonationStarting.value) {
        impersonationTarget.value = null;
      }
    },
  });

  // Opened from a row's «⋯»: the focus goes back to it on close (E-026).
  const { content: impersonationContent } = useMenuDialogFocus({
    open: impersonationOpen,
  });

  const impersonationReasonReady = computed(
    () => impersonationReason.value.trim().length > 0,
  );

  function openImpersonation(user: UserRow): void {
    if (!canImpersonate(user)) return;
    impersonationReason.value = "";
    impersonationReasonError.value = undefined;
    impersonationTarget.value = user;
  }

  async function confirmImpersonation(): Promise<void> {
    const user = impersonationTarget.value;
    if (!user || impersonationStarting.value) return;
    if (!impersonationReasonReady.value) {
      impersonationReasonError.value = t(
        "admin.users.impersonation.reasonRequired",
      );
      void focusFirstInvalidField(
        globalThis.document?.getElementById("impersonation-form"),
      );
      return;
    }
    impersonationReasonError.value = undefined;
    impersonationStarting.value = true;
    try {
      // Reloads the app as that account; the dialog stays busy until then.
      await startImpersonating(user.id, impersonationReason.value.trim());
    } catch (error) {
      impersonationStarting.value = false;
      api.notifyError(error, "admin.users.impersonation.failed");
      // The account changed since the list loaded (it lost access, became an
      // Admin or no longer exists): close and show it as it is now.
      const status = api.errorStatus(error);
      if (status === 403 || status === 404) {
        impersonationTarget.value = null;
        await refreshUsers();
      }
    }
  }

  /** The Admin's "⋯" menu of a row: activity, and acting as the account. */
  function rowMenu(user: UserRow) {
    return [
      {
        label: t("admin.users.viewActivity"),
        icon: "i-lucide-history",
        to: activityLink(user),
      },
      ...(canImpersonate(user)
        ? [
            {
              label: t("admin.users.impersonation.button"),
              icon: "i-lucide-venetian-mask",
              color: "warning" as const,
              disabled: impersonationStarting.value,
              onSelect: () => openImpersonation(user),
            },
          ]
        : []),
    ];
  }

  return {
    impersonationTarget,
    impersonationReason,
    impersonationStarting,
    impersonationReasonError,
    impersonationOpen,
    impersonationContent,
    impersonationReasonReady,
    confirmImpersonation,
    rowMenu,
  };
}
