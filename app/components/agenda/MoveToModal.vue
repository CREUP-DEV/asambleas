<script setup lang="ts">
import type { AgendaItemDto } from "~~/shared/types/api";

/**
 * «Mover a…» (UXS-13): puts an item anywhere in the agenda at once, instead
 * of one step per press of the move buttons. The organizer chooses the item
 * it goes under (or none: a root item) and its place among the new
 * siblings; the dialog checks the move (planAgendaMoveTo) and emits where
 * it goes, and the agenda page sends it in one reorder, with the
 * confirmation of a final agenda asked as for any other move. The item's
 * sub-items go with it. Opens on the item's current place.
 */

const props = defineProps<{
  /** The whole agenda, as the page has it. */
  items: readonly AgendaItemDto[];
  /** The item to move; null while closed. */
  itemId: string | null;
}>();

const open = defineModel<boolean>("open", { default: false });
const emit = defineEmits<{
  move: [itemId: string, parentId: string | null, index: number];
}>();

const { t } = useI18n();

/** The select's value for «Ninguno: punto principal» (null is no value). */
const ROOT = "__root__";

const parent = ref<string>(ROOT);
/** Its place among the new siblings: 0 is the first. */
const position = ref(0);

const item = computed(
  () => props.items.find((entry) => entry.id === props.itemId) ?? null,
);
const numbers = computed(() => agendaNumbers(props.items));
const unlistedMark = computed(() => t("agenda.unlisted.inText"));

function label(entry: { id: string; title: string }): string {
  return numberedAgendaTitle(
    numbers.value.get(entry.id),
    entry.title,
    unlistedMark.value,
  );
}

const parentOptions = computed(() => [
  { label: t("agenda.move.toRoot"), value: ROOT },
  ...(props.itemId
    ? agendaMoveParents(props.items, props.itemId).map((node) => ({
        label: label(node.item),
        value: node.item.id,
      }))
    : []),
]);

const parentId = computed(() => (parent.value === ROOT ? null : parent.value));

const siblings = computed(() =>
  props.itemId
    ? agendaMoveSiblings(props.items, props.itemId, parentId.value)
    : [],
);

const positionOptions = computed(() => [
  { label: t("agenda.move.toFirst"), value: 0 },
  ...siblings.value.map((sibling, index) => ({
    label: t("agenda.move.toAfter", { item: label(sibling) }),
    value: index + 1,
  })),
]);

const plan = computed(() =>
  props.itemId
    ? planAgendaMoveTo(
        props.items,
        props.itemId,
        parentId.value,
        position.value,
      )
    : null,
);

/** Opening: the item's current place. */
watch(open, (isOpen) => {
  if (!isOpen || !props.itemId) return;
  const place = agendaItemPlace(props.items, props.itemId);
  parent.value = place?.parentId ?? ROOT;
  position.value = Math.max(0, place?.index ?? 0);
});

/** Another parent: last among its sub-items, where a new one goes. */
watch(parent, () => {
  if (!open.value || !props.itemId) return;
  const place = agendaItemPlace(props.items, props.itemId);
  position.value =
    place && place.parentId === parentId.value
      ? place.index
      : siblings.value.length;
});

function confirm(): void {
  if (!props.itemId || !plan.value) return;
  emit("move", props.itemId, parentId.value, position.value);
  open.value = false;
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="t('agenda.move.toTitle')"
    :description="
      item ? t('agenda.move.toDescription', { title: label(item) }) : undefined
    "
  >
    <template #body>
      <form
        id="agenda-move-to"
        class="space-y-4"
        data-testid="agenda-move-to"
        @submit.prevent="confirm"
      >
        <UFormField :label="t('agenda.move.toParent')" name="parentId">
          <USelectMenu
            v-model="parent"
            :items="parentOptions"
            value-key="value"
            :aria-label="
              selectMenuLabel(t('agenda.move.toParent'), parentOptions, parent)
            "
            :search-input="
              parentOptions.length > 8
                ? labelledSearch(t('agenda.move.toParentSearch'))
                : false
            "
            :ui="{
              value: 'whitespace-normal text-start',
              itemLabel: 'whitespace-normal',
            }"
            class="w-full"
          />
        </UFormField>

        <UFormField
          v-if="siblings.length > 0"
          :label="t('agenda.move.toPosition')"
          name="position"
        >
          <USelectMenu
            v-model="position"
            :items="positionOptions"
            value-key="value"
            :aria-label="
              selectMenuLabel(
                t('agenda.move.toPosition'),
                positionOptions,
                position,
              )
            "
            :search-input="false"
            :ui="{
              value: 'whitespace-normal text-start',
              itemLabel: 'whitespace-normal',
            }"
            class="w-full"
          />
        </UFormField>
        <p v-else-if="parentId !== null" class="text-muted text-sm">
          {{ t("agenda.move.toOnly") }}
        </p>

        <p
          v-if="!plan"
          class="text-muted text-sm"
          role="status"
          data-testid="agenda-move-to-unchanged"
        >
          {{ t("agenda.move.toUnchanged") }}
        </p>
      </form>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton
          color="neutral"
          variant="outline"
          :label="t('common.cancel')"
          @click="open = false"
        />
        <UButton
          type="submit"
          form="agenda-move-to"
          icon="i-lucide-move"
          :label="t('agenda.move.toConfirm')"
          :disabled="!plan"
          data-testid="agenda-move-to-confirm"
        />
      </div>
    </template>
  </UModal>
</template>
