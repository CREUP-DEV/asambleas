import type {
  AssemblyDto,
  SeatingPlanDto,
  SeatingSourceStaleData,
} from "~~/shared/types/api";
import { SEATING_STALE_REASON } from "~~/shared/constants/errorReasons";
import type { useApi } from "~/composables/api/useApi";
import { seatingRefusal } from "./-model";
import type { useSeatingPlan } from "./useSeatingPlan";

/**
 * Sala and the Intranet's attendees: «Sincronizar» and what it says once
 * done, reading the attendees of another assembly (or its own again), and
 * the label of that other assembly for the sync line.
 */
export function useSeatingIntranet(options: {
  plan: Readonly<Ref<SeatingPlanDto | undefined>>;
  seating: Pick<
    ReturnType<typeof useSeatingPlan>,
    "sync" | "refresh" | "setSource"
  >;
  api: ReturnType<typeof useApi>;
  assemblyLabel: (assembly: Pick<AssemblyDto, "number" | "type">) => string;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const { plan, seating, api, assemblyLabel } = options;

  async function onSync(): Promise<void> {
    const { result, error } = await seating.sync();
    if (error) {
      api.notifyError(error, "seating.sync.failedToast");
      return;
    }
    if (!result) return;
    if (!result.called) {
      toast.add({
        title: t("seating.sync.throttled"),
        color: "neutral",
        icon: "i-lucide-clock",
      });
      return;
    }
    switch (result.plan.sync.status) {
      case "ok":
        toast.add({
          title: t("seating.sync.done"),
          color: "success",
          icon: "i-lucide-check",
        });
        return;
      case "failed":
        toast.add({
          title: t("seating.sync.failedToast"),
          color: "warning",
          icon: "i-lucide-cloud-alert",
        });
        return;
      case "unavailable":
        // The line says nothing about it: only whoever pressed is told.
        toast.add({
          title: t("seating.sync.unavailable"),
          color: "neutral",
          icon: "i-lucide-cloud",
        });
        return;
      default:
        // not_found is said by the line itself.
        return;
    }
  }

  const sourceOpen = ref(false);
  const sourceSaving = ref(false);

  async function chooseSource(sourceAssemblyId: string | null): Promise<void> {
    if (sourceSaving.value) return;
    sourceSaving.value = true;
    try {
      await seating.setSource(sourceAssemblyId);
      sourceOpen.value = false;
      toast.add({
        title: t("seating.source.saved"),
        color: "success",
        icon: "i-lucide-check",
      });
    } catch (error) {
      if (seatingRefusal<SeatingSourceStaleData>(error, SEATING_STALE_REASON)) {
        sourceOpen.value = false;
        seating.refresh();
      }
      api.notifyError(error, "seating.source.failed");
    } finally {
      sourceSaving.value = false;
    }
  }

  /** The label of the assembly the attendees are read from, when not its own. */
  const sourceId = computed(() => plan.value?.sourceAssemblyId ?? null);
  const sourceFetch = useAsyncData<Pick<AssemblyDto, "number" | "type"> | null>(
    computed(() => `seating-source-${sourceId.value ?? "none"}`),
    async () => {
      if (!sourceId.value) return null;
      try {
        const source = await api.get<AssemblyDto>(
          `/api/assemblies/${encodeURIComponent(sourceId.value)}`,
        );
        return { number: source.number, type: source.type };
      } catch {
        return null;
      }
    },
    { server: false, lazy: true, default: () => null },
  );
  const sourceLabel = computed(() =>
    sourceId.value
      ? sourceFetch.data.value
        ? assemblyLabel(sourceFetch.data.value)
        : t("seating.source.other")
      : null,
  );

  return {
    onSync,
    sourceOpen,
    sourceSaving,
    chooseSource,
    sourceId,
    sourceLabel,
  };
}
