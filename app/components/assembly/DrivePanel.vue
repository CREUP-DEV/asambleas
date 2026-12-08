<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import { DRIVE_SETTINGS_ANCHOR } from "~~/shared/constants/drive";
import type { AssemblyDrivePreviewDto } from "~~/shared/types/api";
import { isDriveAssemblyFolderName } from "~~/shared/utils/driveFolderName";
import {
  driveFailureKey,
  drivePreviewGroups,
} from "~/composables/assembly/-drive";
import type { DriveFolderMode } from "./DriveFolderChoice.vue";

/**
 * «Copia en Drive» in the assembly's settings: the folder of the shared
 * drive «Asamblea General» the public documentation is copied to, made by
 * the platform («Crear la carpeta») or pasted as a link; how the copy stands, why it fails, the item folders it uses;
 * «Sincronizar ahora», and under «Más» what a copy would change, another
 * folder, or no copy at all (what is in Drive stays). The notice of a copy
 * failing for over an hour leads here (#copia-drive).
 */

const { t } = useI18n();
const route = useRoute();
const { assembly } = useCurrentAssembly();
const {
  drive,
  pending,
  error,
  busy,
  refresh,
  bind,
  createFolder,
  unbind,
  syncNow,
  preview,
} = useAssemblyDrive();

const changing = ref(false);
const folderMode = ref<DriveFolderMode>("create");
const folderName = ref("");
const folderInput = ref("");
const foldersOpen = ref(false);

const choiceAssembly = computed(() => ({
  type: assembly.value?.type ?? "AGO",
  number: assembly.value?.number ?? null,
  startDate: assembly.value ? new Date(assembly.value.startDate) : null,
  location: assembly.value?.location ?? "",
}));

const showForm = computed(
  () =>
    drive.value?.configured === true && (!drive.value.bound || changing.value),
);

watch(showForm, (shown) => {
  if (!shown) return;
  folderInput.value = "";
  folderMode.value = "create";
});

const canSubmitFolder = computed(() => {
  if (folderMode.value === "link") return folderInput.value.trim() !== "";
  const name = folderName.value.trim();
  return (
    name !== "" &&
    !!assembly.value &&
    isDriveAssemblyFolderName(name, assembly.value)
  );
});

async function submitFolder() {
  if (!canSubmitFolder.value || busy.value) return;
  const done =
    folderMode.value === "link"
      ? await bind(folderInput.value.trim())
      : await createFolder(folderName.value.trim());
  if (done) changing.value = false;
}

// Unbind ------------------------------------------------------------------------

const unbindOpen = ref(false);

async function confirmUnbind() {
  if (await unbind()) unbindOpen.value = false;
}

// Preview -----------------------------------------------------------------------

const previewOpen = ref(false);
const previewLoading = ref(false);
const previewResult = ref<AssemblyDrivePreviewDto | null>(null);
const previewGroups = computed(() =>
  previewResult.value ? drivePreviewGroups(previewResult.value.operations) : [],
);

async function openPreview() {
  previewResult.value = null;
  previewOpen.value = true;
  previewLoading.value = true;
  try {
    previewResult.value = await preview();
    if (!previewResult.value) previewOpen.value = false;
  } finally {
    previewLoading.value = false;
  }
}

const moreItems = computed<DropdownMenuItem[]>(() => [
  {
    label: t("assembly.drive.preview.action"),
    icon: "i-lucide-list-checks",
    onSelect: () => void openPreview(),
  },
  {
    label: t("assembly.drive.change"),
    icon: "i-lucide-folder-pen",
    onSelect: () => {
      changing.value = true;
    },
  },
  {
    label: t("assembly.drive.unbind.action"),
    icon: "i-lucide-folder-x",
    color: "error",
    onSelect: () => {
      unbindOpen.value = true;
    },
  },
]);

// The notice's link lands here once the hub has the assembly and this has
// its status: the router's own scroll came before the card existed.
const scrolled = ref(false);
watch(
  drive,
  async (value) => {
    if (!value || scrolled.value) return;
    if (route.hash !== `#${DRIVE_SETTINGS_ANCHOR}`) return;
    scrolled.value = true;
    await nextTick();
    document
      .getElementById(DRIVE_SETTINGS_ANCHOR)
      ?.scrollIntoView({ block: "start" });
  },
  { immediate: true },
);
</script>

<template>
  <UCard
    :id="DRIVE_SETTINGS_ANCHOR"
    as="section"
    class="scroll-mt-20"
    aria-labelledby="settings-drive-title"
    data-testid="assembly-drive-panel"
  >
    <template #header>
      <div class="space-y-1">
        <h3 id="settings-drive-title" class="text-highlighted font-semibold">
          {{ t("assembly.drive.title") }}
        </h3>
        <p class="text-muted text-sm">
          {{ t("assembly.drive.intro") }}
        </p>
      </div>
    </template>

    <div v-if="!drive && pending" class="space-y-2" role="status">
      <span class="sr-only">{{ t("common.loading") }}</span>
      <USkeleton class="h-4 w-2/3" aria-hidden="true" />
      <USkeleton class="h-4 w-1/3" aria-hidden="true" />
    </div>

    <div
      v-else-if="!drive"
      class="flex flex-wrap items-center justify-between gap-3"
    >
      <p class="text-muted text-sm">
        {{ error ? t("assembly.drive.loadError") : "" }}
      </p>
      <UButton
        color="neutral"
        variant="outline"
        icon="i-lucide-refresh-cw"
        :label="t('assembly.drive.retry')"
        @click="refresh()"
      />
    </div>

    <p v-else-if="!drive.configured" class="text-muted text-sm">
      {{ t("assembly.drive.unconfigured") }}
    </p>

    <form
      v-else-if="showForm"
      id="assembly-drive-form"
      class="space-y-3"
      @submit.prevent="submitFolder"
    >
      <AssemblyDriveFolderChoice
        v-model:mode="folderMode"
        v-model:name="folderName"
        v-model:link="folderInput"
        :assembly="choiceAssembly"
        :disabled="busy === 'bind'"
      />
      <div class="flex flex-wrap justify-end gap-2">
        <UButton
          v-if="changing"
          color="neutral"
          variant="outline"
          :label="t('common.cancel')"
          :disabled="busy === 'bind'"
          @click="changing = false"
        />
        <UButton
          type="submit"
          :icon="
            folderMode === 'create'
              ? 'i-lucide-folder-plus'
              : 'i-lucide-folder-check'
          "
          :label="
            t(
              folderMode === 'create'
                ? 'assembly.drive.choice.createSubmit'
                : 'assembly.drive.form.submit',
            )
          "
          :loading="busy === 'bind'"
          :disabled="!canSubmitFolder"
        />
      </div>
    </form>

    <div v-else class="space-y-3">
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <UIcon
          name="i-lucide-folder"
          class="text-muted size-4 shrink-0"
          aria-hidden="true"
        />
        <span class="text-highlighted min-w-0 font-medium break-words">
          {{ drive.folderName ?? t("assembly.drive.folderUnnamed") }}
        </span>
        <ULink
          v-if="drive.folderUrl"
          :to="drive.folderUrl"
          target="_blank"
          rel="noopener noreferrer"
          :aria-label="`${t('assembly.drive.open')} ${t('document.file.opensNewTab')}`"
          class="text-primary inline-flex items-center gap-1 underline underline-offset-2"
        >
          {{ t("assembly.drive.open") }}
          <UIcon
            name="i-lucide-external-link"
            class="size-3.5"
            aria-hidden="true"
          />
        </ULink>
      </div>

      <AssemblyDriveLine
        v-if="assembly"
        :drive="drive"
        :status="assembly.status"
      />
      <p
        v-if="drive.failures > 0"
        class="text-muted max-w-prose text-sm"
        data-testid="assembly-drive-failure"
      >
        {{ t(driveFailureKey(drive.lastError)) }}
      </p>

      <UCollapsible v-if="drive.folders.length > 0" v-model:open="foldersOpen">
        <UButton
          color="neutral"
          variant="link"
          size="sm"
          :icon="foldersOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
          :label="
            t(
              'assembly.drive.folders.title',
              { count: drive.folders.length },
              drive.folders.length,
            )
          "
          class="px-0"
        />
        <template #content>
          <ul class="mt-2 space-y-1 text-sm">
            <li
              v-for="folder in drive.folders"
              :key="folder.slot"
              class="flex flex-wrap items-center gap-2"
            >
              <ULink
                :to="folder.url"
                target="_blank"
                rel="noopener noreferrer"
                :aria-label="`${folder.name} ${t('document.file.opensNewTab')}`"
                class="text-default hover:text-primary underline underline-offset-2"
              >
                {{ folder.name }}
              </ULink>
              <UBadge
                v-if="folder.adopted"
                color="neutral"
                variant="subtle"
                size="sm"
                :label="t('assembly.drive.folders.adopted')"
              />
            </li>
          </ul>
        </template>
      </UCollapsible>
    </div>

    <template v-if="drive?.configured && drive.bound && !changing" #footer>
      <div class="flex flex-wrap justify-end gap-2">
        <UDropdownMenu :items="moreItems" :content="{ align: 'end' }">
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-ellipsis"
            :label="t('assembly.drive.more')"
            :disabled="busy !== null"
          />
        </UDropdownMenu>
        <UButton
          icon="i-lucide-refresh-cw"
          :label="t('assembly.drive.syncNow')"
          :loading="busy === 'sync'"
          :disabled="busy !== null && busy !== 'sync'"
          @click="syncNow()"
        />
      </div>
    </template>
  </UCard>

  <UModal
    v-model:open="unbindOpen"
    :title="t('assembly.drive.unbind.title')"
    :description="t('assembly.drive.unbind.description')"
    :dismissible="busy !== 'unbind'"
  >
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton
          color="neutral"
          variant="outline"
          :label="t('common.cancel')"
          :disabled="busy === 'unbind'"
          @click="unbindOpen = false"
        />
        <UButton
          color="error"
          icon="i-lucide-folder-x"
          :label="t('assembly.drive.unbind.confirm')"
          :loading="busy === 'unbind'"
          @click="confirmUnbind"
        />
      </div>
    </template>
  </UModal>

  <UModal
    v-model:open="previewOpen"
    :title="t('assembly.drive.preview.title')"
    :description="t('assembly.drive.preview.description')"
    :ui="{ content: 'max-w-2xl' }"
  >
    <template #body>
      <div v-if="previewLoading" class="space-y-2" role="status">
        <span class="sr-only">{{ t("common.loading") }}</span>
        <USkeleton class="h-4 w-1/2" aria-hidden="true" />
        <USkeleton class="h-4 w-2/3" aria-hidden="true" />
        <USkeleton class="h-4 w-1/3" aria-hidden="true" />
      </div>
      <template v-else-if="previewResult">
        <p v-if="previewResult.status !== 'ready'" class="text-muted text-sm">
          {{ t(`assembly.drive.preview.${previewResult.status}`) }}
        </p>
        <p v-else-if="previewGroups.length === 0" class="text-muted text-sm">
          {{ t("assembly.drive.preview.empty") }}
        </p>
        <div v-else class="space-y-4" data-testid="assembly-drive-preview">
          <section v-for="group in previewGroups" :key="group.kind">
            <h4 class="text-highlighted text-sm font-semibold">
              {{
                t(
                  `assembly.drive.preview.kinds.${group.kind}`,
                  { count: group.names.length },
                  group.names.length,
                )
              }}
            </h4>
            <ul class="text-muted mt-1 list-disc space-y-0.5 ps-5 text-sm">
              <li
                v-for="(name, index) in group.names"
                :key="`${group.kind}-${index}`"
                class="break-words"
              >
                {{ name }}
              </li>
            </ul>
          </section>
        </div>
      </template>
    </template>
  </UModal>
</template>
