<script setup lang="ts">
import type { ConvocationVersionDto } from "~~/shared/types/api";
import { focusOnClose } from "~/composables/accessibility/menuDialogFocus";
import { cancelStaleRead } from "~/composables/fetch/cancelStaleRead";

/**
 * The signed convocatorias a later upload replaced (UXS-15), kept on disk:
 * each one's name, when it was uploaded and replaced, and a link to open it
 * (GET .../convocation/versions). Only for those who may replace the signed
 * convocatoria (`AssemblyDto.can.manage`, the server's `assembly:manage`),
 * who are also the only ones its file route serves them to; nothing shows
 * while there are none. Each can be deleted, after a confirmation (DELETE
 * .../convocation/versions/[stored name], owner's decision of 2026-12-16):
 * its file goes and the list no longer names it. The current one is not
 * here: «Quitar el PDF» takes it away. A closed assembly lists them without
 * the deletion, but to an Admin (useAssemblyWritable).
 */
const { t, locale } = useI18n();
const api = useApi();
const toast = useToast();
const { assembly, apiBase } = useCurrentAssembly();

const canManage = computed(() => Boolean(assembly.value?.can.manage));
const writable = useAssemblyWritable();
/** Read again when the signed convocatoria changes (replaced or removed). */
const currentUrl = computed(
  () => assembly.value?.convocationFile?.url ?? "none",
);

const { data, status, refresh } = useAsyncData(
  () =>
    `convocation-versions-${assembly.value?.id ?? "none"}-${currentUrl.value}`,
  async () => {
    if (!canManage.value || !apiBase.value) return [];
    try {
      return await api.get<ConvocationVersionDto[]>(
        `${apiBase.value}/convocation/versions`,
      );
    } catch {
      // A list beside the page: when it cannot be read, it is left out.
      return [];
    }
  },
  { server: false, lazy: true, default: () => [] },
);
const versions = computed(() => (canManage.value ? data.value : []));
/**
 * The last one was deleted from here: the section stays, saying so, so the
 * focus has somewhere to go.
 */
const emptied = ref(false);

const headingId = useId();
const heading = useTemplateRef<HTMLElement>("heading");
const list = useTemplateRef<HTMLElement>("list");

function dates(version: ConvocationVersionDto): string {
  const replaced = formatDateTime(version.replacedAt, {
    locale: locale.value,
  });
  return version.uploadedAt
    ? t("convocation.versions.uploadedReplaced", {
        uploaded: formatDateTime(version.uploadedAt, { locale: locale.value }),
        replaced,
      })
    : t("convocation.versions.replaced", { replaced });
}

/** The stored name the URL ends in, which names it to the server. */
function storedName(version: ConvocationVersionDto): string {
  return version.url.slice(version.url.lastIndexOf("/") + 1);
}

// Delete -------------------------------------------------------------------------

const target = ref<ConvocationVersionDto | null>(null);
/** The name the dialog shows, kept while it closes. */
const shownName = ref("");
watch(target, (value) => {
  if (value) shownName.value = value.name;
});
const deleting = ref(false);
const confirmOpen = computed({
  get: () => target.value !== null,
  set: (open: boolean) => {
    if (!open && !deleting.value) target.value = null;
  },
});

/**
 * Where the focus goes as the dialog closes after a deletion: that row is
 * gone, so the delete button of the one now in its place (or the last),
 * else the heading. On cancel or failure the dialog gives it back to its
 * button.
 */
let focusIndex: number | null = null;
const confirmContent = {
  onCloseAutoFocus: (event: Event) => {
    const index = focusIndex;
    focusIndex = null;
    if (index === null) return;
    const buttons =
      list.value?.querySelectorAll<HTMLElement>("[data-version-delete]") ?? [];
    const next = buttons[Math.min(index, buttons.length - 1)];
    if (!focusOnClose(event, next)) focusOnClose(event, heading.value);
  },
};

async function confirmDelete(): Promise<void> {
  const version = target.value;
  if (!version || deleting.value || !apiBase.value) return;
  const index = versions.value.findIndex((entry) => entry.url === version.url);
  deleting.value = true;
  try {
    const left = await api.send<ConvocationVersionDto[]>(
      `${apiBase.value}/convocation/versions/${encodeURIComponent(storedName(version))}`,
      { method: "DELETE" },
    );
    data.value = left;
    cancelStaleRead({ status, refresh });
    emptied.value = left.length === 0;
    focusIndex = Math.max(index, 0);
    target.value = null;
    toast.add({
      title: t("convocation.versions.deleted"),
      color: "success",
      icon: "i-lucide-check",
    });
  } catch (error) {
    api.notifyError(error, "convocation.versions.deleteError");
    // Deleted meanwhile, or the list moved: read it again.
    target.value = null;
    await refresh({ dedupe: "cancel" });
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <section
    v-if="versions.length > 0 || emptied"
    class="border-default flex flex-col gap-2 rounded-lg border p-4"
    :aria-labelledby="headingId"
    data-testid="convocation-versions"
  >
    <h3
      :id="headingId"
      ref="heading"
      tabindex="-1"
      class="text-highlighted text-sm font-semibold focus:outline-none"
    >
      {{ t("convocation.versions.title") }}
    </h3>
    <p v-if="versions.length === 0" class="text-muted text-sm">
      {{ t("convocation.versions.empty") }}
    </p>
    <template v-else>
      <p class="text-muted text-sm">
        {{ t("convocation.versions.description") }}
      </p>
      <ul ref="list" class="flex flex-col gap-2">
        <li
          v-for="version in versions"
          :key="version.url"
          class="flex min-w-0 items-start justify-between gap-2"
        >
          <div class="flex min-w-0 flex-col">
            <a
              :href="version.url"
              target="_blank"
              rel="noopener"
              class="text-primary inline-flex min-w-0 items-center gap-1.5 text-sm font-medium break-all underline-offset-2 hover:underline"
              :aria-label="`${version.name} ${t('document.file.opensNewTab')}`"
            >
              <UIcon name="i-lucide-file-text" class="size-4 shrink-0" />
              {{ version.name }}
            </a>
            <span class="text-muted text-xs">{{ dates(version) }}</span>
          </div>
          <UButton
            v-if="writable"
            color="error"
            variant="ghost"
            size="sm"
            icon="i-lucide-trash-2"
            class="shrink-0"
            :label="t('convocation.versions.delete')"
            :aria-label="
              t('convocation.versions.deleteNamed', { name: version.name })
            "
            :disabled="deleting"
            data-version-delete
            @click="target = version"
          />
        </li>
      </ul>
    </template>

    <UModal
      v-model:open="confirmOpen"
      :title="t('convocation.versions.deleteTitle')"
      :description="
        t('convocation.versions.deleteDescription', { name: shownName })
      "
      :content="confirmContent"
      :dismissible="!deleting"
    >
      <template #footer>
        <div class="flex w-full flex-wrap justify-end gap-2">
          <UButton
            color="neutral"
            variant="outline"
            :label="t('common.cancel')"
            :disabled="deleting"
            @click="confirmOpen = false"
          />
          <UButton
            color="error"
            icon="i-lucide-trash-2"
            :label="t('convocation.versions.deleteConfirm')"
            :loading="deleting"
            @click="confirmDelete"
          />
        </div>
      </template>
    </UModal>
  </section>
</template>
