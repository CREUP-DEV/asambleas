<script setup lang="ts">
import { intlLocale } from "~/utils/format";

/**
 * How much of something was read: "12 de 30", a thin bar, and how many were
 * read on an earlier revision. Admin statistics only.
 */
const props = defineProps<{
  read: number;
  changed: number;
  total: number;
}>();

const { t, locale } = useI18n();

const share = computed(() =>
  props.total > 0 ? Math.round((props.read / props.total) * 100) : 0,
);
/**
 * The share as the UI's language writes a percentage («40 %» in Spanish,
 * «40%» in English, «% 40» in Basque), never a sign placed by hand.
 */
const shareText = computed(() =>
  new Intl.NumberFormat(intlLocale(locale.value), {
    style: "percent",
    maximumFractionDigits: 0,
  }).format(share.value / 100),
);
</script>

<template>
  <div v-if="total > 0" class="min-w-28">
    <p class="text-sm whitespace-nowrap">
      <span class="text-highlighted font-medium">{{
        t("admin.stats.readOf", { read, total })
      }}</span>
      <span class="text-muted"> · {{ shareText }}</span>
    </p>
    <UProgress
      :model-value="share"
      size="xs"
      class="mt-1"
      :aria-label="t('admin.stats.readOf', { read, total })"
    />
    <p v-if="changed > 0" class="text-muted mt-0.5 text-xs">
      {{ t("admin.stats.changedCount", changed) }}
    </p>
  </div>
  <span v-else class="text-dimmed text-sm">–</span>
</template>
