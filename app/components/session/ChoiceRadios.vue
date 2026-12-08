<script setup lang="ts">
import { radioKeyTarget, radioTabStop } from "./-voteControls";

/**
 * One choice among a few, as buttons a finger hits (M-119, E-129): a roll
 * call's sense of vote for a delegation, or an amendment's option in a vote
 * between alternatives (M-118, E-128). A radio group (`role="radiogroup"`
 * named by `label`, each button `role="radio"` with `aria-checked`): Tab
 * stops once per group, at the checked choice, and the left and right
 * arrows move and check, as the WAI-ARIA pattern says; the up and down
 * arrows, Home and End still scroll the dialog (radioKeyTarget). Small
 * buttons, apart from each other, 36 px tall on a phone, two per line there.
 */
const props = defineProps<{
  /** What the group decides, for screen readers (the delegation, the amendment). */
  label: string;
  items: {
    value: string;
    label: string;
    /** The name a screen reader says, when the label alone is not enough. */
    ariaLabel?: string;
    /** Its colour once checked; neutral by default. */
    color?: "primary" | "error" | "neutral";
  }[];
}>();

const model = defineModel<string | null>({ required: true });

const checked = computed(() =>
  props.items.findIndex((item) => item.value === model.value),
);
const tabStop = computed(() => radioTabStop(checked.value));

function select(index: number): void {
  const item = props.items[index];
  if (item) model.value = item.value;
}

function onKeydown(event: KeyboardEvent): void {
  const group = event.currentTarget as HTMLElement;
  const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
  const from = radios.indexOf(event.target as HTMLElement);
  if (from === -1) return;
  const next = radioKeyTarget(event.key, from, radios.length);
  if (next === null) return;
  event.preventDefault();
  select(next);
  radios[next]?.focus();
}
</script>

<template>
  <div
    role="radiogroup"
    :aria-label="label"
    class="grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap sm:gap-1"
    @keydown="onKeydown"
  >
    <UButton
      v-for="(item, index) in items"
      :key="item.value"
      size="sm"
      role="radio"
      class="justify-center max-sm:min-h-9"
      :label="item.label"
      :aria-label="item.ariaLabel"
      :aria-checked="index === checked"
      :tabindex="index === tabStop ? 0 : -1"
      :color="index === checked ? (item.color ?? 'neutral') : 'neutral'"
      :variant="index === checked ? 'solid' : 'outline'"
      @click="select(index)"
    />
  </div>
</template>
