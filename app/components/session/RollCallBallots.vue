<script setup lang="ts">
import type {
  RollCallChoice,
  RollCallVoter,
  VoteBallotInput,
} from "~~/shared/utils/rollCall";

/**
 * A registered vote called delegation by delegation (user's decision of
 * 2026-11-21): one row per voter at the headcount the roll is called from
 * (the latest one until the first mark pins it), in its order (a delegated
 * one says who votes for it), with what it votes. The counts come from
 * these rows. `choices` are what a delegation may vote: in favour, against,
 * abstention and «No vota», or, in a vote between alternatives, each
 * option, abstention and «No vota». Every row needs a mark (the server
 * refuses a roll call that leaves one out). «Todas: …» marks every row at
 * once, to correct after, and «Las demás: no votan» those still unmarked.
 * When a newer count
 * is taken after the first mark (`stale`), one line says so and offers
 * «Pasar lista con el nuevo» (`recall`): the rows stay those of the pinned
 * count until the Mesa takes it.
 *
 * Fifty delegations are called in a hurry (M-119, E-129): each row is a
 * radio group named by its acronym (SessionChoiceRadios: buttons apart, 36
 * px tall on a phone, one Tab stop per row, arrows to move), and the list
 * grows with the dialog, whose body is the only thing that scrolls.
 */
const props = defineProps<{
  voters: RollCallVoter[];
  choices: { choice: RollCallChoice; option?: number; label: string }[];
  /**
   * A newer headcount was taken after the first mark: one line says so and
   * offers to call it.
   */
  stale?: boolean;
}>();
const emit = defineEmits<{ recall: [] }>();

const ballots = defineModel<VoteBallotInput[]>({ required: true });

const { t } = useI18n();
const allId = useId();

function key(choice: RollCallChoice, option?: number | null): string {
  return choice === "option" ? `option:${option ?? 0}` : choice;
}

const byMember = computed(
  () =>
    new Map(
      ballots.value.map((ballot) => [
        ballot.memberId,
        key(ballot.choice, ballot.option),
      ]),
    ),
);

/** Each choice as a radio, coloured once checked as before. */
const items = computed(() =>
  props.choices.map((entry) => ({
    value: key(entry.choice, entry.option),
    label: entry.label,
    color:
      entry.choice === "against"
        ? ("error" as const)
        : entry.choice === "in_favor" || entry.choice === "option"
          ? ("primary" as const)
          : ("neutral" as const),
  })),
);

function choose(memberId: string, value: string | null): void {
  const entry = props.choices.find(
    (item) => key(item.choice, item.option) === value,
  );
  if (!entry) return;
  const rest = ballots.value.filter((ballot) => ballot.memberId !== memberId);
  ballots.value = [
    ...rest,
    {
      memberId,
      choice: entry.choice,
      ...(entry.choice === "option" ? { option: entry.option ?? 0 } : {}),
    },
  ];
}

function chooseAll(entry: { choice: RollCallChoice; option?: number }): void {
  ballots.value = props.voters.map((voter) => ({
    memberId: voter.memberId,
    choice: entry.choice,
    ...(entry.choice === "option" ? { option: entry.option ?? 0 } : {}),
  }));
}

/** «No vota» for the rows still unmarked; the others keep their mark. */
function restNotVoting(): void {
  ballots.value = [
    ...ballots.value,
    ...props.voters
      .filter((voter) => !byMember.value.has(voter.memberId))
      .map((voter) => ({
        memberId: voter.memberId,
        choice: "not_voting" as const,
      })),
  ];
}

/** How many rows each choice has; unmarked ones are counted apart. */
const totals = computed(() =>
  props.choices.map((entry) => {
    const wanted = key(entry.choice, entry.option);
    const count = props.voters.filter(
      (voter) => byMember.value.get(voter.memberId) === wanted,
    ).length;
    return { label: entry.label, count };
  }),
);
const unmarked = computed(
  () =>
    props.voters.filter((voter) => !byMember.value.has(voter.memberId)).length,
);
</script>

<template>
  <div class="space-y-2">
    <p
      v-if="stale"
      class="text-default flex flex-wrap items-center gap-1.5 text-sm"
      role="status"
    >
      <UIcon
        name="i-lucide-users-round"
        class="text-warning size-4 shrink-0"
        aria-hidden="true"
      />
      <span>{{ t("session.rollCall.newHeadcount") }}</span>
      <UButton
        size="sm"
        color="neutral"
        variant="outline"
        class="max-sm:min-h-9"
        icon="i-lucide-refresh-ccw"
        :label="t('session.rollCall.recall')"
        @click="emit('recall')"
      />
    </p>
    <div
      role="group"
      :aria-labelledby="allId"
      class="flex flex-wrap items-center gap-1.5"
    >
      <span :id="allId" class="text-muted text-sm">
        {{ t("session.rollCall.all") }}
      </span>
      <UButton
        v-for="entry in choices.filter((item) => item.choice !== 'not_voting')"
        :key="key(entry.choice, entry.option)"
        size="sm"
        color="neutral"
        variant="outline"
        class="max-sm:min-h-9"
        :label="entry.label"
        :aria-label="`${t('session.rollCall.all')} ${entry.label}`"
        @click="chooseAll(entry)"
      />
      <UButton
        v-if="unmarked > 0 && unmarked < voters.length"
        size="sm"
        color="neutral"
        variant="outline"
        class="max-sm:min-h-9"
        :label="t('session.rollCall.restNotVoting')"
        @click="restNotVoting"
      />
    </div>
    <ul
      class="border-default divide-default divide-y rounded-lg border"
      :aria-label="t('session.rollCall.title')"
    >
      <li
        v-for="voter in voters"
        :key="voter.memberId"
        class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
      >
        <span class="min-w-0">
          <span class="text-highlighted font-medium">{{ voter.acronym }}</span>
          <span v-if="voter.delegate" class="text-muted text-xs">
            ·
            {{
              t("session.rollCall.votedBy", { code: voter.delegate.acronym })
            }}
          </span>
        </span>
        <SessionChoiceRadios
          class="w-full sm:w-auto"
          :label="voter.acronym"
          :items="items"
          :model-value="byMember.get(voter.memberId) ?? null"
          @update:model-value="(value) => choose(voter.memberId, value)"
        />
      </li>
    </ul>
    <p class="text-muted text-xs tabular-nums" aria-live="polite">
      {{ totals.map((item) => `${item.label} ${item.count}`).join(" · ") }}
      <template v-if="unmarked > 0">
        · {{ t("session.rollCall.unmarked", { count: unmarked }, unmarked) }}
      </template>
    </p>
  </div>
</template>
