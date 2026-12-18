<script setup lang="ts">
import { assemblyApi, documentApi } from "~/composables/document/-apiPaths";
import { toLocaleCode } from "~~/shared/constants/locales";
import type { ExportVariant } from "~~/shared/constants/export";
import type {
  ExportJobDto,
  ExportJobStatus,
  ExportJobStatusDto,
} from "~~/shared/types/api";

/**
 * Asks the server for a document's PDF export, polls the job and offers
 * the file: POST /api/assemblies/{assembly}/documents/{document}/export
 * with `{ variant, locale, justified }` (clean or annotated text), or
 * `exportUrl` when given.
 *
 * Status comes from GET /api/exports/{jobId}/status (pending, processing,
 * done, failed). The result is a plain download link: opening a window
 * after the polling would be blocked as a popup.
 *
 * A long queue is not a failure (INF-1): after a few minutes the button
 * keeps the same job and asks every 15 s, with nothing new on screen, and
 * gives up only after half an hour. Asking again while the same export
 * still waits in the queue gets that job back from the server
 * (enqueueExport), so «Reintentar» never piles up renders.
 *
 * The annotated PDF names the CEA offices to whoever sees them, so it is
 * internal (SEG-5): once it is ready for such a reader, an info button
 * beside the download points to the documentation package («Descargar con
 * enmiendas»), built as a public reader, for filing or sending it outside.
 */
const props = withDefaults(
  defineProps<{
    /** Assembly slug or id. */
    assembly?: string;
    /** Document slug or id. */
    document?: string;
    variant?: ExportVariant;
    /** Explicit export endpoint (takes precedence). */
    exportUrl?: string;
    label?: string;
    size?: "xs" | "sm" | "md" | "lg" | "xl";
    color?: "primary" | "secondary" | "neutral";
    buttonVariant?: "solid" | "outline" | "soft" | "subtle" | "ghost" | "link";
    /**
     * Started from elsewhere (a menu item calling `start`): nothing shows
     * until the export is asked for.
     */
    hideIdle?: boolean;
  }>(),
  {
    assembly: undefined,
    document: undefined,
    variant: undefined,
    exportUrl: undefined,
    label: undefined,
    size: "sm",
    color: "neutral",
    buttonVariant: "soft",
    hideIdle: false,
  },
);

type ExportState = "idle" | "starting" | "polling" | "done" | "failed";

const POLL_FIRST_MS = 1_000;
const POLL_MAX_MS = 5_000;
/** After this long the job is still awaited, but asked about less often. */
const POLL_SLOW_AFTER_MS = 3 * 60_000;
const POLL_SLOW_MS = 15_000;
/** Give up after this long without a result (a lost job). */
const POLL_TIMEOUT_MS = 30 * 60_000;

const { t, locale } = useI18n();
const api = useApi();
const { justifiedText } = useAccessibilityPreferences();
const { seesExecutiveMembers } = useMe();
const toast = useToast();

const state = ref<ExportState>("idle");
const jobStatus = ref<ExportJobStatus | null>(null);
const jobId = ref<string | null>(null);
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let startedAt = 0;
let generation = 0;

const endpoint = computed(() => {
  if (props.exportUrl) return props.exportUrl;
  if (!props.assembly || !props.document) return null;
  return `${documentApi(assemblyApi(props.assembly), props.document)}/export`;
});

const downloadUrl = computed(() =>
  jobId.value
    ? `/api/exports/${encodeURIComponent(jobId.value)}/download`
    : null,
);

const idleLabel = computed(() => {
  if (props.label) return props.label;
  if (props.variant === "annotated") return t("workspace.export.annotated");
  if (props.variant === "clean") return t("workspace.export.clean");
  return t("export.exportPdf");
});

/**
 * The done state's texts, named after the variant so the clean and the
 * annotated PDF offered side by side do not read alike. A custom `label`
 * keeps the generic ones: that button stands alone.
 */
const doneTexts = computed(() => {
  const variant = props.label ? undefined : props.variant;
  if (variant === "annotated") {
    return {
      download: t("workspace.export.downloadAnnotated"),
      ready: t("workspace.export.readyAnnotated"),
      again: t("workspace.export.againAnnotated"),
    };
  }
  if (variant === "clean") {
    return {
      download: t("workspace.export.downloadClean"),
      ready: t("workspace.export.readyClean"),
      again: t("workspace.export.againClean"),
    };
  }
  return {
    download: t("export.download"),
    ready: t("export.ready"),
    again: t("workspace.export.again"),
  };
});

/** The annotated PDF, ready for someone it names the CEA offices to. */
const showsInternalHint = computed(
  () =>
    props.variant === "annotated" &&
    state.value === "done" &&
    seesExecutiveMembers.value,
);

const busyLabel = computed(() =>
  state.value === "starting" ? t("export.starting") : t("export.generating"),
);

/** Announced to screen readers as the job moves on. */
const announcement = computed(() => {
  switch (state.value) {
    case "starting":
    case "polling":
      return busyLabel.value;
    case "done":
      return doneTexts.value.ready;
    case "failed":
      return t("export.failed");
    default:
      return "";
  }
});

function stopPolling(): void {
  clearTimeout(pollTimer);
  pollTimer = undefined;
}

function fail(message?: string): void {
  stopPolling();
  state.value = "failed";
  toast.add({
    title: t("export.failed"),
    description: message,
    color: "error",
    icon: "i-lucide-circle-alert",
  });
}

function schedulePoll(delay: number, gen: number): void {
  pollTimer = setTimeout(() => void poll(delay, gen), delay);
}

async function poll(delay: number, gen: number): Promise<void> {
  if (gen !== generation || !jobId.value) return;
  try {
    const result = await api.get<ExportJobStatusDto>(
      `/api/exports/${encodeURIComponent(jobId.value)}/status`,
    );
    if (gen !== generation) return;
    jobStatus.value = result.status;
    if (result.status === "done") {
      stopPolling();
      state.value = "done";
      toast.add({
        title: doneTexts.value.ready,
        color: "success",
        icon: "i-lucide-file-check",
      });
      return;
    }
    if (result.status === "failed") {
      fail();
      return;
    }
  } catch (error) {
    if (gen !== generation) return;
    // Network hiccups are retried; a real refusal ends the job.
    const status = api.errorStatus(error);
    if (status !== null && status < 500) {
      api.notifyError(error, "export.failed");
      stopPolling();
      state.value = "failed";
      return;
    }
  }
  const waited = Date.now() - startedAt;
  if (waited > POLL_TIMEOUT_MS) {
    fail(t("workspace.export.timeout"));
    return;
  }
  schedulePoll(
    waited > POLL_SLOW_AFTER_MS
      ? POLL_SLOW_MS
      : Math.min(Math.round(delay * 1.5), POLL_MAX_MS),
    gen,
  );
}

async function start(): Promise<void> {
  if (
    !endpoint.value ||
    state.value === "starting" ||
    state.value === "polling"
  ) {
    return;
  }
  stopPolling();
  generation += 1;
  const gen = generation;
  state.value = "starting";
  jobStatus.value = null;
  jobId.value = null;
  try {
    const body: Record<string, string | boolean> = {
      locale: toLocaleCode(locale.value),
      justified: justifiedText.value,
    };
    if (props.document && props.variant) body.variant = props.variant;
    const result = await api.send<ExportJobDto>(endpoint.value, { body });
    if (gen !== generation) return;
    jobId.value = result.jobId;
    state.value = "polling";
    startedAt = Date.now();
    schedulePoll(POLL_FIRST_MS, gen);
  } catch (error) {
    if (gen !== generation) return;
    state.value = "failed";
    api.notifyError(error, "export.failed");
  }
}

function reset(): void {
  stopPolling();
  generation += 1;
  state.value = "idle";
  jobId.value = null;
  jobStatus.value = null;
}

watch(endpoint, reset);
watch(() => props.variant, reset);
onBeforeUnmount(() => {
  generation += 1;
  stopPolling();
});

defineExpose({ start });
</script>

<template>
  <span class="inline-flex items-center gap-1">
    <UButton
      v-if="state === 'done' && downloadUrl"
      :to="downloadUrl"
      external
      download
      icon="i-lucide-download"
      color="success"
      :variant="buttonVariant"
      :size="size"
      :label="doneTexts.download"
    />
    <UButton
      v-else-if="!hideIdle || state !== 'idle'"
      :icon="state === 'failed' ? 'i-lucide-rotate-ccw' : 'i-lucide-file-text'"
      :color="state === 'failed' ? 'error' : color"
      :variant="buttonVariant"
      :size="size"
      :loading="state === 'starting' || state === 'polling'"
      :disabled="!endpoint"
      :label="
        state === 'starting' || state === 'polling'
          ? busyLabel
          : state === 'failed'
            ? t('workspace.export.retry')
            : idleLabel
      "
      @click="start"
    />
    <!-- Internal (SEG-5): where to get what may go outside. -->
    <UPopover v-if="showsInternalHint" :content="{ align: 'start' }">
      <UButton
        icon="i-lucide-info"
        color="neutral"
        variant="ghost"
        :size="size"
        :aria-label="t('workspace.export.internalLabel')"
        data-testid="export-internal-hint"
      />
      <template #content>
        <p class="text-default max-w-[min(22rem,calc(100vw-2rem))] p-3 text-sm">
          {{ t("workspace.export.internalHint") }}
        </p>
      </template>
    </UPopover>
    <!-- Started from a menu, the menu asks for it again. -->
    <UButton
      v-if="state === 'done' && !hideIdle"
      icon="i-lucide-refresh-cw"
      color="neutral"
      variant="ghost"
      :size="size"
      :aria-label="doneTexts.again"
      @click="
        reset();
        start();
      "
    />
    <span class="sr-only" role="status" aria-live="polite">
      {{ announcement }}
    </span>
  </span>
</template>
