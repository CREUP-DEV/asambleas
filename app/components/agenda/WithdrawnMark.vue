<script setup lang="ts">
/**
 * The quiet mark after the title of an agenda item whose document was
 * withdrawn after it was published (`AgendaItemDto.withdrawn`, DOC-6): the
 * item keeps its number so the ones after it never move, and this says it
 * will not be dealt with. Neutral, never a status colour; the reason shows
 * on hover and, for screen readers, as its description (a `hidden` text,
 * like AgendaItemNumber's, so it never joins the accessible name of the row
 * link or heading it sits in).
 */
const { t } = useI18n();
const hintId = useId();
</script>

<template>
  <span
    class="ms-2 inline-block rounded-sm border border-current/30 px-1.5 align-middle text-[0.75em] leading-normal font-normal whitespace-nowrap"
    :title="t('document.progress.all.withdrawn')"
    :aria-describedby="hintId"
    data-testid="agenda-withdrawn"
    >{{ t("common.status.document.withdrawn") }}</span
  ><span :id="hintId" hidden>{{ t("document.progress.all.withdrawn") }}</span>
</template>
