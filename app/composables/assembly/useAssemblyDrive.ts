import type {
  AssemblyDriveDto,
  AssemblyDriveFolderResultDto,
  AssemblyDrivePreviewDto,
} from "~~/shared/types/api";
import { errorPayload } from "../api/useApi";
import { cancelStaleRead } from "../fetch/cancelStaleRead";
import { driveRequestErrorKey, driveRequestErrorParams } from "./-drive";

/** After «Sincronizar ahora», how often the panel asks how the copy went. */
const SYNC_POLL_MS = 15_000;
/** And for how long at most (20 × 15 s), within the endpoint's rate limit. */
const SYNC_POLL_TIMES = 20;

/**
 * The two ways an assembly gets its folder in Drive, for any assembly (the
 * one just created has no page yet): «Crear la carpeta» (POST
 * …/drive/folder) and a pasted link (PUT …/drive). Each toasts how it went
 * and gives the binding, or null when it was refused (toasted too), and
 * whether the refusal was a conflict: the binding changed since it was read.
 */
export interface DriveFolderOutcome {
  drive: AssemblyDriveDto | null;
  conflict: boolean;
}

export function useDriveFolderRequests() {
  const { t } = useI18n();
  const toast = useToast();
  const api = useApi();

  /** Toasts a refusal with the panel's own words, else notifyError's. */
  function notify(failure: unknown, titleKey: string): void {
    const payload = errorPayload(failure);
    const key = driveRequestErrorKey(payload);
    if (key) {
      toast.add({
        id: `assembly-drive-${key}`,
        title: t(titleKey),
        description: t(key, driveRequestErrorParams(payload)),
        color: "error",
        icon: "i-lucide-circle-alert",
      });
      return;
    }
    api.notifyError(failure, titleKey);
  }

  async function createFolder(
    apiBase: string,
    name: string,
    boundAt: string | null,
    errorTitleKey = "assembly.drive.createError",
  ): Promise<DriveFolderOutcome> {
    try {
      const result = await api.send<AssemblyDriveFolderResultDto>(
        `${apiBase}/drive/folder`,
        { body: { name, boundAt } },
      );
      toast.add({
        id: "assembly-drive-bound",
        title: t(
          result.created
            ? "assembly.drive.folderCreated"
            : "assembly.drive.folderFound",
          { name: result.drive.folderName ?? name },
        ),
        color: "success",
        icon: "i-lucide-folder-check",
      });
      return { drive: result.drive, conflict: false };
    } catch (failure) {
      notify(failure, errorTitleKey);
      return { drive: null, conflict: api.isConflict(failure) };
    }
  }

  async function bindLink(
    apiBase: string,
    folder: string,
    boundAt: string | null,
    errorTitleKey = "assembly.drive.bindError",
  ): Promise<DriveFolderOutcome> {
    try {
      const result = await api.send<AssemblyDriveDto>(`${apiBase}/drive`, {
        method: "PUT",
        body: { folder, boundAt },
      });
      toast.add({
        id: "assembly-drive-bound",
        title: t("assembly.drive.bound"),
        color: "success",
        icon: "i-lucide-folder-check",
      });
      return { drive: result, conflict: false };
    } catch (failure) {
      notify(failure, errorTitleKey);
      return { drive: null, conflict: api.isConflict(failure) };
    }
  }

  return { createFolder, bindLink, notify };
}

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

  const { data, pending, error, status, refresh, execute } =
    useReadFetch<AssemblyDriveDto>(url, {
      key: computed(() => `assembly-drive-${apiBase.value}`),
      dedupe: "defer",
      immediate: false,
      watch: false,
    });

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
  const requests = useDriveFolderRequests();

  /**
   * The binding again after a conflict, never joining a read on its way (a
   * poll), which may have left before the change that refused it (REC-8).
   */
  function reread(): void {
    void refresh({ dedupe: "cancel" });
  }

  /** A write's answer on screen; a read on its way must not undo it. */
  function written(result: AssemblyDriveDto): void {
    data.value = result;
    cancelStaleRead({ status, refresh });
  }

  /** Toasts a refusal; a conflict reads the binding again. */
  function notify(failure: unknown, fallbackKey: string): void {
    requests.notify(failure, fallbackKey);
    if (api.isConflict(failure)) reread();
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

  /** After a bind: the binding shown, its first copy followed. */
  function bound(outcome: DriveFolderOutcome): boolean {
    const result = outcome.drive;
    if (!result) {
      // Someone bound or unbound since: show what is there now.
      if (outcome.conflict) reread();
      return false;
    }
    written(result);
    // The first copy is queued by the bind: follow it.
    pollUntilRan(result, SYNC_POLL_TIMES);
    return true;
  }

  /** Binds to the folder pasted (a URL or an id); true when it did. */
  async function bind(folder: string): Promise<boolean> {
    busy.value = "bind";
    try {
      return bound(
        await requests.bindLink(
          apiBase.value,
          folder,
          data.value?.boundAt ?? null,
        ),
      );
    } finally {
      busy.value = null;
    }
  }

  /** «Crear la carpeta»: found or made, then bound; true when it was. */
  async function createFolder(name: string): Promise<boolean> {
    busy.value = "bind";
    try {
      return bound(
        await requests.createFolder(
          apiBase.value,
          name,
          data.value?.boundAt ?? null,
        ),
      );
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
      written(result);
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
      written(result);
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
    createFolder,
    unbind,
    syncNow,
    preview,
  };
}
