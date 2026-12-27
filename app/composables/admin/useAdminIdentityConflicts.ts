import type { IdentityResolution } from "~~/shared/constants/identity";
import type {
  IdentityConflictDto,
  IdentityConflictResolveBody,
  IdentityConflictsDto,
} from "~~/shared/types/api";

/** An answer to a conflict waiting for its confirmation. */
export interface PendingIdentityAnswer {
  conflict: IdentityConflictDto;
  resolution: IdentityResolution;
}

/** What the toast says after each answer. */
const DONE_KEYS: Readonly<Record<IdentityResolution, string>> = {
  same_account: "admin.users.identity.relinked",
  other_account: "admin.users.identity.retired",
  release_address: "admin.users.identity.released",
  dismissed: "admin.users.identity.dismissed",
};

/**
 * The refused sign-ins «Usuarios» asks about: an address of the platform
 * whose Google account is not the one its user signs in with. The answer
 * («Volver a vincular», «Liberar la dirección», «Es otra persona» or
 * «Descartar»), its confirmation and POST
 * /api/admin/identity-conflicts/[id]/resolve. `resolved` runs after a change,
 * since the accounts listed below change with it.
 */
export function useAdminIdentityConflicts(resolved: () => Promise<void>) {
  const { t } = useI18n();
  const toast = useToast();
  const api = useApi();

  const { data, error, refresh } = useReadFetch<IdentityConflictsDto>(
    "/api/admin/identity-conflicts",
    { key: "admin-identity-conflicts" },
  );
  const conflicts = computed(() => data.value?.items ?? []);

  const pending = ref<PendingIdentityAnswer | null>(null);
  const saving = ref(false);
  const confirmOpen = computed({
    get: () => pending.value !== null,
    set: (open: boolean) => {
      if (!open && !saving.value) pending.value = null;
    },
  });

  function ask(
    conflict: IdentityConflictDto,
    resolution: IdentityResolution,
  ): void {
    pending.value = { conflict, resolution };
  }

  async function confirm(): Promise<void> {
    const answer = pending.value;
    if (!answer || saving.value) return;
    saving.value = true;
    try {
      const body: IdentityConflictResolveBody = {
        resolution: answer.resolution,
      };
      await api.send(
        `/api/admin/identity-conflicts/${answer.conflict.id}/resolve`,
        { method: "POST", body },
      );
      toast.add({
        title: t(DONE_KEYS[answer.resolution], {
          user: answer.conflict.user.name,
          email: answer.conflict.email,
        }),
        color: "success",
        icon: "i-lucide-check",
      });
    } catch (failure) {
      api.notifyError(failure, "admin.users.identity.failed");
    } finally {
      saving.value = false;
      pending.value = null;
    }
    // After a failure too: someone else may have settled it meanwhile.
    await Promise.all([refresh(), resolved()]);
  }

  return {
    conflicts,
    error,
    refresh,
    pending,
    saving,
    confirmOpen,
    ask,
    confirm,
  };
}
