import type {
  AssemblyDriveDto,
  AssemblyDrivePreviewDto,
} from "~~/shared/types/api";
import { errorPayload } from "../api/useApi";
import { driveRequestErrorKey } from "./-drive";

/** After «Sincronizar ahora», how often the panel asks how the copy went. */
const SYNC_POLL_MS = 15_000;
/** And for how long at most (20 × 15 s), within the endpoint's rate limit. */
const SYNC_POLL_TIMES = 20;

/**
 * The copy of the current assembly's documentation in Google Drive
 * (AssemblyDriveDto), for whoever manages assemblies: read once when the
 * page opens (its rate limit is shared with binding), then after each
 * change made here, and every 15 s for a while after a sync is asked for,
 * until the copy reports it ran. Nothing for anyone else.
 */
export function useAssemblyDrive() {
  const { t } = useI18n();
  const toast = useToast();
  const api = useApi();
  const { assembly, apiBase } = useCurrentAssembly();

  const manages = computed(() => assembly.value?.can.manage === true);
  const url = computed(() => `${apiBase.value}/drive`);

  const { data, pending, error, refresh, execute } = useFetch<AssemblyDriveDto>(
    url,
    {
      key: computed(() => `assembly-drive-${apiBase.value}`),
      dedupe: "defer",
      immediate: false,
      watch: false,
    },
  );

  // Each page that shows it reads it anew: the copy runs on its own, so
  // what another page read (the cache under the same key) may be old.
  watch(
    manages,
    (yes) => {
      if (yes) void execute();
    },
    { immediate: true },
  );

  const busy = ref<"bind" | "unbind" | "sync" | null>(null);

  /** Toasts a refusal with the panel's own words, else notifyError's. */
  function notify(failure: unknown, fallbackKey: string): void {
    const key = driveRequestErrorKey(errorPayload(failure));
    if (key) {
      toast.add({
        id: `assembly-drive-${key}`,
        title: t(fallbackKey),
        description: t(key),
        color: "error",
        icon: "i-lucide-circle-alert",
      });
      return;
    }
    api.notifyError(failure, fallbackKey);
    if (api.isConflict(failure)) void refresh();
  }

  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  function stopPolling(): void {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  }
  onScopeDispose(stopPolling);

  /** Asks again until the last attempt or the last copy moves. */
  function pollUntilRan(before: AssemblyDriveDto, left: number): void {
    stopPolling();
    if (left <= 0) return;
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      await refresh();
      const now = data.value;
      if (
        !now ||
        !now.bound ||
        now.lastAttemptAt !== before.lastAttemptAt ||
        now.syncedAt !== before.syncedAt
      ) {
        return;
      }
      pollUntilRan(before, left - 1);
    }, SYNC_POLL_MS);
  }

  /** Binds to the folder pasted (a URL or an id); true when it did. */
  async function bind(folder: string): Promise<boolean> {
    busy.value = "bind";
    try {
      const result = await api.send<AssemblyDriveDto>(url.value, {
        method: "PUT",
        body: { folder, boundAt: data.value?.boundAt ?? null },
      });
      data.value = result;
      toast.add({
        id: "assembly-drive-bound",
        title: t("assembly.drive.bound"),
        color: "success",
        icon: "i-lucide-folder-check",
      });
      // The first copy is queued by the bind: follow it.
      pollUntilRan(result, SYNC_POLL_TIMES);
      return true;
    } catch (failure) {
      notify(failure, "assembly.drive.bindError");
      return false;
    } finally {
      busy.value = null;
    }
  }

  /** Stops copying; what is already in Drive stays there. */
  async function unbind(): Promise<boolean> {
    const boundAt = data.value?.boundAt;
    if (!boundAt) return false;
    busy.value = "unbind";
    try {
      const result = await api.send<AssemblyDriveDto>(url.value, {
        method: "DELETE",
        query: { boundAt },
      });
      stopPolling();
      data.value = result;
      toast.add({
        id: "assembly-drive-unbound",
        title: t("assembly.drive.unbound"),
        color: "success",
        icon: "i-lucide-folder-x",
      });
      return true;
    } catch (failure) {
      notify(failure, "assembly.drive.unbindError");
      return false;
    } finally {
      busy.value = null;
    }
  }

  /** Queues a sync now and follows it for a while. */
  async function syncNow(): Promise<void> {
    busy.value = "sync";
    try {
      const result = await api.send<AssemblyDriveDto>(`${url.value}/sync`);
      data.value = result;
      toast.add({
        id: "assembly-drive-sync",
        title: t("assembly.drive.syncRequested"),
        color: "neutral",
        icon: "i-lucide-refresh-cw",
      });
      pollUntilRan(result, SYNC_POLL_TIMES);
    } catch (failure) {
      notify(failure, "assembly.drive.syncError");
    } finally {
      busy.value = null;
    }
  }

  /** What a sync would do now, without doing it; null when it failed. */
  async function preview(): Promise<AssemblyDrivePreviewDto | null> {
    try {
      return await api.get<AssemblyDrivePreviewDto>(`${url.value}/preview`);
    } catch (failure) {
      notify(failure, "assembly.drive.previewError");
      return null;
    }
  }

  return {
    drive: data,
    pending,
    error,
    busy,
    manages,
    refresh,
    bind,
    unbind,
    syncNow,
    preview,
  };
}
