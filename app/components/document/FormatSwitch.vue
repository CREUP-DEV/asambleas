<script setup lang="ts">
import { mayUseFileFormat } from "~~/shared/utils/documentFormat";
import type { DocumentDto, DocumentUpdateBody } from "~~/shared/types/api";

/**
 * Switches an unpublished document between text on the platform and an
 * uploaded PDF (PUT .../documents/[document] with `format`). It sits above
 * the PDF, says that the document uses one and offers the text; beside the
 * editor's buttons it is the button alone (`compact`). It offers the
 * other format after a confirmation that says what changes: a PDF takes no
 * amendments, and the draft text or the PDF already uploaded stays for a
 * switch back.
 *
 * Presenters are offered a PDF only for types that take no amendments (as
 * when they create it, and as the server enforces: mayUseFileFormat); going
 * back to text is always possible. With `pending` (unsaved changes on the
 * page) the switch waits for them to be saved, so it never overwrites them
 * or trips the optimistic lock.
 *
 * Emits `updated` with the stored document and `stale` after a conflict.
 */
const props = withDefaults(
  defineProps<{
    document: DocumentDto;
    /** "/api/assemblies/{assembly}/documents/{document}" (slugs or ids). */
    documentApi: string;
    disabled?: boolean;
    /** The page holds unsaved changes. */
    pending?: boolean;
    /**
     * The button alone, among the editor's own buttons: the editor already
     * shows that the document is a text.
     */
    compact?: boolean;
  }>(),
  { disabled: false, pending: false, compact: false },
);

const emit = defineEmits<{
  updated: [document: DocumentDto];
  stale: [];
}>();

const { t } = useI18n();
const toast = useToast();
const { send, notifyError, isConflict } = useApi();

const isFile = computed(() => props.document.format === "file");
const target = computed(() => (isFile.value ? "structured" : "file"));

/** Presenters may turn into a PDF only what takes no amendments. */
const offered = computed(
  () =>
    isFile.value ||
    mayUseFileFormat(props.document.kind, props.document.can.manage),
);

/** Something of the current format would be set aside by the switch. */
const keepsCurrent = computed(() =>
  isFile.value
    ? props.document.fileUrl !== null
    : (props.document.workingVersion?.blocks.length ?? 0) > 0,
);

const open = ref(false);
const saving = ref(false);

/**
 * Compact, with unsaved changes: the button stays focusable (aria-disabled,
 * a click that does nothing) so the keyboard and screen readers get why it
 * waits, which a disabled button never shows (E-108).
 */
const waits = computed(() => props.pending && !props.disabled && !saving.value);
const saveFirstId = useId();

function openConfirm(): void {
  if (waits.value) return;
  open.value = true;
}

async function confirm(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  try {
    const body: DocumentUpdateBody = {
      format: target.value,
      updatedAt: props.document.updatedAt,
    };
    const updated = await send<DocumentDto>(props.documentApi, {
      method: "PUT",
      body,
    });
    open.value = false;
    emit("updated", updated);
    const done = t(`document.formatSwitch.done.${target.value}`);
    toast.add({ title: done, color: "success", icon: "i-lucide-check" });
  } catch (error) {
    notifyError(error, "document.formatSwitch.error");
    if (isConflict(error)) {
      open.value = false;
      emit("stale");
    }
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div
    v-if="offered"
    :class="
      compact
        ? 'inline-flex'
        : 'border-default bg-elevated/50 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border px-3 py-2 text-sm'
    "
    data-testid="document-format-switch"
  >
    <!-- Compact: why it waits is the tooltip on the button itself, which
         keeps the focus while it waits (aria-disabled), and a hidden line
         it points to for screen readers (E-108). -->
    <template v-if="compact">
      <UTooltip :text="t('document.formatSwitch.saveFirst')" :disabled="!waits">
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-lucide-file-up"
          :class="waits ? 'cursor-not-allowed opacity-75' : undefined"
          :label="t(`document.formatSwitch.to.${target}`)"
          :disabled="disabled || saving"
          :aria-disabled="waits ? 'true' : undefined"
          :aria-describedby="waits ? saveFirstId : undefined"
          @click="openConfirm"
        />
      </UTooltip>
      <span v-if="waits" :id="saveFirstId" class="sr-only">{{
        t("document.formatSwitch.saveFirst")
      }}</span>
    </template>
    <p v-else class="text-default flex min-w-0 items-start gap-2">
      <UIcon
        :name="isFile ? 'i-lucide-file-type' : 'i-lucide-file-text'"
        class="text-muted mt-0.5 size-4 shrink-0"
        aria-hidden="true"
      />
      <span>
        {{ t(`document.formatSwitch.current.${document.format}`) }}
        <span v-if="pending" class="text-muted block text-xs">
          {{ t("document.formatSwitch.saveFirst") }}
        </span>
      </span>
    </p>
    <UButton
      v-if="!compact"
      color="neutral"
      variant="outline"
      size="sm"
      :icon="isFile ? 'i-lucide-file-text' : 'i-lucide-file-up'"
      :label="t(`document.formatSwitch.to.${target}`)"
      :disabled="disabled || pending || saving"
      @click="open = true"
    />

    <UModal
      v-model:open="open"
      :title="t(`document.formatSwitch.confirm.${target}.title`)"
      :dismissible="!saving"
    >
      <template #body>
        <ul class="text-default list-disc space-y-1 ps-5 text-sm">
          <li>{{ t(`document.formatSwitch.confirm.${target}.effect`) }}</li>
          <li v-if="keepsCurrent">
            {{ t(`document.formatSwitch.confirm.${target}.kept`) }}
          </li>
        </ul>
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
            :icon="isFile ? 'i-lucide-file-text' : 'i-lucide-file-up'"
            :label="t(`document.formatSwitch.to.${target}`)"
            :loading="saving"
            @click="confirm"
          />
        </div>
      </template>
    </UModal>
  </div>
</template>
