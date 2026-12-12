<script setup lang="ts">
/**
 * An amendment's code in the control sheet's «Enmiendas», a link to it in
 * its document, with the eye that opens it in a floating window without
 * leaving the sheet («Vista previa»). One component for the table and the
 * cards (ARQ-26); `emphasis` sets it in medium weight, as the card's title.
 */
const props = defineProps<{
  to: string;
  code: string;
  emphasis?: boolean;
}>();
const emit = defineEmits<{ preview: [] }>();

const { t } = useI18n();

const previewLabel = computed(() =>
  t("controlSheet.preview.amendmentAria", { code: props.code }),
);
</script>

<template>
  <ULink
    :to="to"
    :class="[
      'text-highlighted underline-offset-2 hover:underline',
      emphasis ? 'font-medium' : '',
    ]"
  >
    {{ code }}
  </ULink>
  <ControlSheetPreviewButton
    compact
    class="-my-1"
    :label="previewLabel"
    @preview="emit('preview')"
  />
</template>
