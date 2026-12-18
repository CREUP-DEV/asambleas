<script setup lang="ts">
import type { SheetRowDocument } from "~/composables/control-sheet/-model";

/**
 * What the control sheet's «General» says of a document under or beside its
 * title: «N enmiendas», which opens them in «Enmiendas», «N tuyas», which
 * opens the reader's own there (UXM-13), and «N sin
 * responder» for a document the reader presents (user's decision of
 * 2026-11-21). Each only when there is any. One component for the table and
 * the cards (ARQ-26); `compact` in the table, large enough for a finger in
 * the cards (M-127). The caller lays them out.
 */
const props = defineProps<{
  document: SheetRowDocument;
  /** How many of its amendments «Enmiendas» lists. */
  amendments: number;
  /** Of them, how many wait for the reader's answer as its presenter. */
  awaiting: number;
  /**
   * Of them, how many the reader's member signs (UXM-13): «N tuyas», which
   * opens them in «Enmiendas» with «Mis enmiendas» on. 0 hides it.
   */
  own?: number;
  compact?: boolean;
}>();
const emit = defineEmits<{ amendments: []; ownAmendments: [] }>();

const { t } = useI18n();

const countLabel = computed(() =>
  t(
    "controlSheet.amendmentCount",
    { count: props.amendments },
    props.amendments,
  ),
);
const openLabel = computed(() =>
  t(
    "controlSheet.openAmendments",
    { count: props.amendments, title: props.document.title },
    props.amendments,
  ),
);
const ownCount = computed(() => props.own ?? 0);
const ownLabel = computed(() =>
  t(
    "controlSheet.ownAmendmentCount",
    { count: ownCount.value },
    ownCount.value,
  ),
);
const openOwnLabel = computed(() =>
  t(
    "controlSheet.openOwnAmendments",
    { count: ownCount.value, title: props.document.title },
    ownCount.value,
  ),
);
const awaitingLabel = computed(() =>
  t("controlSheet.answer.awaiting", { count: props.awaiting }, props.awaiting),
);
</script>

<template>
  <UButton
    v-if="amendments > 0"
    color="primary"
    variant="link"
    size="xs"
    icon="i-lucide-file-pen-line"
    :class="compact ? 'p-0' : 'min-h-8 px-1'"
    :data-sheet-amendments="document.id"
    :label="countLabel"
    :aria-label="openLabel"
    @click="emit('amendments')"
  />
  <UButton
    v-if="amendments > 0 && ownCount > 0"
    color="neutral"
    variant="link"
    size="xs"
    :class="compact ? 'p-0' : 'min-h-8 px-1'"
    :label="ownLabel"
    :aria-label="openOwnLabel"
    @click="emit('ownAmendments')"
  />
  <UBadge
    v-if="awaiting > 0"
    color="warning"
    variant="subtle"
    size="md"
    :class="compact ? 'self-center' : undefined"
    :label="awaitingLabel"
  />
</template>
