<script setup lang="ts" generic="K extends string | number">
import {
  tallyKeyInOtherDialog,
  tallyKeyTile,
  tallyLastKey,
} from "./-voteControls";

/**
 * A secret vote counted ballot by ballot in the console, which the room
 * follows on the projection: one tile per kind of ballot with its count, +1
 * and −1, the keys 1 to n (at most 9) behind `useSingleKeyShortcuts` with
 * their `UKbd`, and «Deshacer el último». The same in every vote form that
 * counts live (VoteFields and the vote between alternatives; M-118, E-128),
 * so the Mesa finds the same keys in each. The parent keeps the counts and
 * the history of ballots added; mounted only while counting live, so the
 * keys work only then (and never in a closed dialog).
 */
const props = withDefaults(
  defineProps<{
    tiles: { key: K; label: string; count: number }[];
    /** The last ballot added or taken back, said once to screen readers. */
    spoken: string;
    /** There is a ballot to take back with «Deshacer el último». */
    canUndo: boolean;
    /** The hint with the keys on; by default «Teclas 1 a n: …». */
    keysHint?: string;
  }>(),
  { keysHint: undefined },
);
const emit = defineEmits<{ add: [key: K]; remove: [key: K]; undo: [] }>();

const { t } = useI18n();
const { enabled: shortcutsOn } = useSingleKeyShortcuts();
const lastKey = computed(() => tallyLastKey(props.tiles.length));
const root = useTemplateRef<HTMLElement>("root");

/**
 * Keys 1 to n add a ballot, except in a field (WCAG 2.1.4: they can be
 * off) or in another dialog stacked over the tiles' own, such as the
 * discard confirmation; a held key adds one, not one per auto-repeat
 * (tallyKeyTile).
 */
useEventListener(window, "keydown", (event: KeyboardEvent) => {
  if (!shortcutsOn.value) return;
  const target = event.target as HTMLElement | null;
  if (tallyKeyInOtherDialog(target, root.value)) return;
  const inField = Boolean(
    target?.closest("input, textarea, select, [contenteditable='true']"),
  );
  const index = tallyKeyTile(event, inField, props.tiles.length);
  const tile = index === null ? undefined : props.tiles[index];
  if (!tile) return;
  event.preventDefault();
  emit("add", tile.key);
});
</script>

<template>
  <div ref="root" class="space-y-2">
    <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <div
        v-for="(tile, index) in tiles"
        :key="String(tile.key)"
        class="border-default flex min-w-0 flex-col items-center gap-2 rounded-lg border p-3"
      >
        <span
          class="text-muted w-full text-center text-sm font-medium break-words"
        >
          {{ tile.label }}
        </span>
        <span class="text-highlighted text-3xl font-bold tabular-nums">
          {{ tile.count }}
        </span>
        <div class="flex items-center gap-1">
          <UButton
            size="lg"
            icon="i-lucide-plus"
            :label="t('session.vote.addBallot')"
            :aria-label="t('session.vote.addBallotFor', { option: tile.label })"
            :aria-keyshortcuts="
              shortcutsOn && index < lastKey ? String(index + 1) : undefined
            "
            @click="emit('add', tile.key)"
          />
          <UButton
            size="lg"
            color="neutral"
            variant="ghost"
            icon="i-lucide-minus"
            :aria-label="
              t('session.vote.removeBallotFor', { option: tile.label })
            "
            :disabled="tile.count === 0"
            @click="emit('remove', tile.key)"
          />
        </div>
        <UKbd
          v-if="shortcutsOn && index < lastKey"
          :value="String(index + 1)"
        />
      </div>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <!-- Mounted with the tiles, before the first ballot, so it is heard. -->
      <p class="sr-only" aria-live="polite">{{ spoken }}</p>
      <UButton
        color="neutral"
        variant="outline"
        size="sm"
        icon="i-lucide-undo-2"
        :label="t('session.vote.undoBallot')"
        :disabled="!canUndo"
        @click="emit('undo')"
      />
      <p class="text-muted text-xs">
        {{
          shortcutsOn
            ? (keysHint ??
              t("session.election.liveCountHintKeys", { last: lastKey }))
            : t("session.vote.liveCountHint")
        }}
      </p>
    </div>
  </div>
</template>
