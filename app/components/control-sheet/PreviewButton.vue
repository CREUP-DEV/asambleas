<script setup lang="ts">
/**
 * The eye beside a document's title or an amendment's code in the control
 * sheet: it opens it in a floating window without leaving the sheet
 * («Vista previa»). One component for the table and the cards (ARQ-26):
 * `compact` in the table, large enough for a finger in the cards. The
 * classes given go on the button.
 */
defineOptions({ inheritAttrs: false });

defineProps<{
  /** What it opens, for screen readers («Vista previa de …»). */
  label: string;
  compact?: boolean;
}>();
const emit = defineEmits<{ preview: [] }>();

const { t } = useI18n();
</script>

<template>
  <UTooltip :text="t('controlSheet.preview.document')">
    <UButton
      v-bind="$attrs"
      color="neutral"
      variant="ghost"
      :size="compact ? 'xs' : 'sm'"
      icon="i-lucide-scan-eye"
      :aria-label="label"
      @click="emit('preview')"
    />
  </UTooltip>
</template>
