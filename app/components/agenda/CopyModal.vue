<script setup lang="ts">
import type {
  AgendaDto,
  AssemblyListDto,
  AssemblySummaryDto,
} from "~~/shared/types/api";
import {
  AGENDA_FINAL_CONFLICT_REASON,
  AGENDA_NOT_EMPTY_REASON,
} from "~~/shared/constants/errorReasons";
import { errorPayload } from "~/composables/api/useApi";
import {
  loadCopySources,
  proposedCopySource,
} from "~/composables/agenda/-copySource";

/**
 * «Copiar de otra asamblea» (UXS-16): fills an empty agenda with the items
 * of another assembly's, written by hand, with their nesting and order
 * (`POST .../agenda/copy`); never documents, amendments, votes or results.
 * It proposes the latest earlier assembly of the same type and shows the
 * main items that will be copied before anything is written. On a final
 * agenda it says the copy goes on record and sends `confirmFinal`; if the
 * agenda turned final meanwhile (409 `agenda_final`) it reads the assembly
 * again and stays open, now saying so. An agenda that got items meanwhile
 * (409 `agenda_not_empty`) says so, emits `conflict` and closes. The list
 * of assemblies is read when the dialog opens.
 */

const open = defineModel<boolean>("open", { default: false });
const emit = defineEmits<{
  copied: [agenda: AgendaDto, source: AssemblySummaryDto];
  conflict: [];
}>();

const { t } = useI18n();
const api = useApi();
const assemblyLabel = useAssemblyLabel();
const current = useCurrentAssembly();
const { assembly, apiBase } = current;

const assemblies = ref<AssemblySummaryDto[] | null>(null);
const loading = ref(false);
const failed = ref(false);
const choice = ref<string | undefined>(undefined);
const saving = ref(false);

const final = computed(() => Boolean(assembly.value?.agendaFinalizedAt));

async function load(): Promise<void> {
  if (loading.value) return;
  loading.value = true;
  failed.value = false;
  try {
    const list = await loadCopySources((page) =>
      api.get<AssemblyListDto>("/api/assemblies", { page }),
    );
    assemblies.value = list;
    choice.value ??= proposedSource(list);
  } catch {
    failed.value = true;
  } finally {
    loading.value = false;
  }
}

/** The latest earlier assembly of the same type (proposedCopySource). */
function proposedSource(
  list: readonly AssemblySummaryDto[],
): string | undefined {
  const own = assembly.value;
  if (!own) return undefined;
  return proposedCopySource(list, {
    id: own.id,
    type: own.type,
    startDate: own.startDate,
  });
}

watch(open, (isOpen) => {
  if (!isOpen) return;
  if (assemblies.value) choice.value ??= proposedSource(assemblies.value);
  else void load();
});

const options = computed(() =>
  (assemblies.value ?? [])
    .filter((entry) => entry.id !== assembly.value?.id)
    .map((entry) => ({ value: entry.id, label: assemblyLabel(entry) })),
);

const source = computed(
  () => assemblies.value?.find((entry) => entry.id === choice.value) ?? null,
);

// Preview: the main items that will be copied ---------------------------------

const preview = ref<string[] | null>(null);
const previewLoading = ref(false);
const previewFailed = ref(false);
let previewToken = 0;

/**
 * The source's root items, in order, as a guide: never the automatic sub-item
 * of a document nor one whose title the reader does not get. The server's
 * rule (`copyableAgendaItem`) also leaves out an item kept after its document
 * moved away and one whose title is withheld, which the agenda DTO does not
 * mark, so the heading says «its agenda» and not «what is copied».
 */
function copiedRoots(agenda: AgendaDto): string[] {
  return buildAgendaTree(agenda.items)
    .filter((node) => !node.item.auto && !node.item.titleHidden)
    .map((node) => node.item.title);
}

async function loadPreview(entry: AssemblySummaryDto): Promise<void> {
  const token = ++previewToken;
  previewLoading.value = true;
  previewFailed.value = false;
  preview.value = null;
  try {
    const agenda = await api.get<AgendaDto>(
      `/api/assemblies/${encodeURIComponent(entry.slug)}/agenda`,
    );
    if (token === previewToken) preview.value = copiedRoots(agenda);
  } catch {
    if (token === previewToken) previewFailed.value = true;
  } finally {
    if (token === previewToken) previewLoading.value = false;
  }
}

watch(
  [source, open],
  ([entry, isOpen]) => {
    if (!isOpen) return;
    if (entry) void loadPreview(entry);
    else {
      previewToken += 1;
      preview.value = null;
      previewFailed.value = false;
      previewLoading.value = false;
    }
  },
  { immediate: true },
);

const canCopy = computed(
  () =>
    Boolean(source.value) &&
    !previewLoading.value &&
    (previewFailed.value || (preview.value?.length ?? 0) > 0),
);

// Copy ---------------------------------------------------------------------------

async function copy(): Promise<void> {
  const entry = source.value;
  if (!entry || saving.value || !canCopy.value) return;
  saving.value = true;
  try {
    const agenda = await api.send<AgendaDto>(`${apiBase.value}/agenda/copy`, {
      method: "POST",
      body: {
        sourceAssemblyId: entry.id,
        ...(final.value ? { confirmFinal: true } : {}),
      },
    });
    open.value = false;
    emit("copied", agenda, entry);
  } catch (failure) {
    const { reason } = errorPayload(failure);
    if (reason === AGENDA_FINAL_CONFLICT_REASON) {
      // The agenda turned final meanwhile: the dialog now says so, and
      // copying again sends the confirmation.
      await current.refresh();
      return;
    }
    api.notifyError(failure, "agenda.copy.error");
    if (reason === AGENDA_NOT_EMPTY_REASON) {
      open.value = false;
      emit("conflict");
    }
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="t('agenda.copy.title')"
    :description="t('agenda.copy.description')"
    :dismissible="!saving"
  >
    <template #body>
      <div v-if="loading" class="space-y-2" role="status">
        <span class="sr-only">{{ t("agenda.copy.loading") }}</span>
        <USkeleton aria-hidden="true" class="h-9 w-full" />
      </div>
      <UAlert
        v-else-if="failed"
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        :title="t('agenda.copy.loadError')"
        :actions="[
          {
            label: t('agenda.retry'),
            color: 'error',
            variant: 'outline',
            onClick: () => {
              void load();
            },
          },
        ]"
      />
      <form
        v-else
        id="agenda-copy"
        class="space-y-4"
        data-testid="agenda-copy"
        @submit.prevent="copy"
      >
        <UFormField :label="t('agenda.copy.source')" name="sourceAssemblyId">
          <USelectMenu
            v-model="choice"
            :items="options"
            value-key="value"
            :placeholder="t('agenda.copy.placeholder')"
            :search-input="
              options.length > 8
                ? labelledSearch(t('agenda.copy.search'))
                : false
            "
            :aria-label="
              selectMenuLabel(
                t('agenda.copy.source'),
                options,
                choice,
                t('agenda.copy.placeholder'),
              )
            "
            :disabled="saving"
            class="w-full"
          />
        </UFormField>

        <div v-if="previewLoading" class="space-y-2" role="status">
          <span class="sr-only">{{ t("agenda.copy.previewLoading") }}</span>
          <USkeleton aria-hidden="true" class="h-16 w-full" />
        </div>
        <p
          v-else-if="previewFailed"
          class="text-muted text-sm"
          data-testid="agenda-copy-preview-error"
        >
          {{ t("agenda.copy.previewError") }}
        </p>
        <p
          v-else-if="preview && preview.length === 0"
          class="text-muted text-sm"
          role="status"
          data-testid="agenda-copy-preview-empty"
        >
          {{ t("agenda.copy.previewEmpty") }}
        </p>
        <div
          v-else-if="preview"
          class="space-y-1 text-sm"
          data-testid="agenda-copy-preview"
        >
          <p class="text-muted">{{ t("agenda.copy.previewTitle") }}</p>
          <ol
            class="text-default max-h-60 list-decimal space-y-1 overflow-y-auto ps-6"
          >
            <li
              v-for="(title, index) in preview"
              :key="index"
              class="break-words"
            >
              {{ title }}
            </li>
          </ol>
        </div>

        <p v-if="final" class="text-muted text-sm">
          {{ t("agenda.copy.finalNote") }}
        </p>
      </form>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton
          color="neutral"
          variant="outline"
          :label="t('common.cancel')"
          :disabled="saving"
          @click="open = false"
        />
        <UButton
          type="submit"
          form="agenda-copy"
          icon="i-lucide-copy"
          :label="t('agenda.copy.confirm')"
          :loading="saving"
          :disabled="!canCopy"
          data-testid="agenda-copy-confirm"
        />
      </div>
    </template>
  </UModal>
</template>
