<script setup lang="ts">
import type { VoteMethod } from "~~/shared/constants/domain";
import { amendmentVoteMajority } from "~~/shared/constants/domain";
import { defaultVoteMethod, voteMethodsFor } from "~~/shared/utils/votes";
import {
  ALTERNATIVES_OPTION_COUNT,
  alternativeLetter,
  computeAlternativesOutcome,
  type AlternativesTieResolution,
  type AlternativesWinnerOutcome,
} from "~~/shared/utils/alternativesVote";
import {
  alternativesSplitConflict,
  followsProjectedSplit,
  sameAlternatives,
} from "~~/shared/utils/alternativesSplit";
import { amendmentsMeet } from "~~/shared/utils/content/passages";
import type { LiveTally, LiveTallyReveal } from "~~/shared/types/api";
import {
  rollCallCounts,
  rollCallVoters,
  type VoteBallotInput,
} from "~~/shared/utils/rollCall";
import { useSessionConsole } from "~/composables/session/useSessionConsole";
import { sessionTallyRepeatDue } from "~/composables/session/liveTally";
import {
  sessionAlternativesBase,
  sessionAlternativesDecided,
  sessionRollCallHeadcount,
  sessionRollCallKept,
  sessionRollCallPresent,
  sessionRollCallStale,
} from "~/composables/session/sessionModel";
import { statusLabelKey } from "~/utils/statusColors";
import { sessionAlternativesCounted } from "~/composables/session/dirtyDialog";
import { useDirtyDialog } from "~/composables/session/useDirtyDialog";
import { liveBallotStep, type LiveBallotAction } from "./-voteControls";

/**
 * A vote between alternatives (user's decisions of 2026-11-20): the
 * amendments chosen in the bloc are split into «Opción A» and «Opción B»,
 * which the console in control may put on screen; then the Mesa records
 * the votes of each option and the abstentions (blank and invalid ballots
 * in a secret vote). The option with most votes wins (and, in the
 * Estatutos and the regulations, must reach the absolute majority): its
 * amendments are approved and the others rejected. When none wins, the
 * Mesa chooses: reject them all, repeat the vote, or leave them undecided.
 */
const session = useSessionConsole();
const { t, locale } = useI18n();
const toast = useToast();
const alternativesText = useAlternativesVoteText();

const open = computed({
  get: () => session.alternativesDialog.open,
  set: (value: boolean) => {
    session.alternativesDialog.open = value;
  },
});

/** Each amendment's option (its index), or null while unassigned. */
const choice = ref<Record<string, number | null>>({});
/** Every counted method; the voting portal only in an AGET. */
const methods = computed(
  () =>
    voteMethodsFor(session.assembly.value?.type, {
      methods: ["show_of_hands", "roll_call", "secret", "portal"],
    }) as Exclude<VoteMethod, "assent">[],
);
const method = ref<Exclude<VoteMethod, "assent">>("show_of_hands");
const counts = ref<number[]>([0, 0]);
const abstentions = ref(0);
const blank = ref(0);
const invalid = ref(0);
const note = ref("");
/**
 * What a win does to the winning option (user's decision of 2026-11-21):
 * approve it, or only reject the other and vote the winner next against
 * the original text.
 */
const winnerOutcome = ref<AlternativesWinnerOutcome>("approve");
/** The server found no winner (the members present may differ). */
const serverUndecided = ref<"tie" | "short" | null>(null);
const busy = ref(false);
/** This dialog is recording the vote: the amendments it decides are its own. */
const recording = ref(false);

/** Each amendment's option in `options`, or null without them. */
function seedChoice(
  ids: string[],
  options: string[][] | null,
): Record<string, number | null> {
  return Object.fromEntries(
    ids.map((id) => [
      id,
      options ? options.findIndex((option) => option.includes(id)) : null,
    ]),
  );
}

watch(open, (value) => {
  if (!value) return;
  recording.value = false;
  choice.value = seedChoice(
    session.alternativesDialog.ids,
    session.alternativesDialog.options,
  );
  // The assembly's usual method: the portal in an AGET (ENM-12).
  method.value = defaultVoteMethod(
    session.assembly.value?.type,
    methods.value,
  ) as Exclude<VoteMethod, "assent">;
  winnerOutcome.value = "approve";
  resetCounts();
  note.value = "";
});

// The room votes on the options on screen, and the server refuses another
// split of them: when the console in control moves these same amendments to
// another split while this dialog is open, the dialog takes it, keeping the
// counts, and says so once (followsProjectedSplit). A projection of other
// amendments, or of more or fewer, leaves the dialog alone.
watch(
  () => session.roomAlternatives.value,
  (next, previous) => {
    if (!open.value || !next) return;
    if (
      !followsProjectedSplit(
        next,
        previous,
        options.value,
        session.alternativesDialog.ids,
      )
    ) {
      return;
    }
    session.alternativesDialog.ids = next.flat();
    session.alternativesDialog.options = next.map((option) => [...option]);
    choice.value = seedChoice(next.flat(), next);
    serverUndecided.value = null;
    toast.add({
      id: "session-alternatives-split",
      title: t("session.alternatives.splitUpdated"),
      color: "info",
      icon: "i-lucide-monitor",
    });
  },
);

// A registered vote: each delegation of the headcount the roll is called
// from chooses an option, abstains or does not vote (user's decision of
// 2026-11-21); the counts follow, as the server takes them.
const ballots = ref<VoteBallotInput[]>([]);
/**
 * The headcount the roll was called from: the latest one when the Mesa
 * marked the first ballot, kept after it (owner's decision of 2026-12-08),
 * so a count taken mid-list never changes the rows. The form then offers
 * «Pasar lista con el nuevo»; the server refuses a roll from an older count
 * (roll_call_headcount_changed). A correction of the same count keeps the
 * ballots of the delegations still voting.
 */
const calledFrom = ref<string | null>(null);
/**
 * The rows' ballots; marking the first one pins the latest headcount as the
 * roll's.
 */
const markedBallots = computed<VoteBallotInput[]>({
  get: () => ballots.value,
  set: (list) => {
    if (ballots.value.length === 0 || calledFrom.value === null) {
      calledFrom.value = session.voteHeadcount.value?.id ?? null;
    }
    ballots.value = list;
  },
});
/**
 * The headcount the roll is called from (sessionRollCallHeadcount): the
 * console is the Mesa's, which gets every count whole, so no copy is kept.
 */
const rollCallHeadcount = computed(() =>
  sessionRollCallHeadcount({
    calledFrom: ballots.value.length > 0 ? calledFrom.value : null,
    latest: session.voteHeadcount.value,
    headcounts: session.headcounts.data.value?.headcounts ?? null,
  }),
);
const rollCallList = computed(() =>
  method.value === "roll_call" && rollCallHeadcount.value
    ? rollCallVoters(rollCallHeadcount.value.entries)
    : [],
);
const rollCall = computed(() => rollCallList.value.length > 0);
const rollCallChoices = computed(() => [
  ...Array.from({ length: ALTERNATIVES_OPTION_COUNT }, (_, index) => ({
    choice: "option" as const,
    option: index,
    label: alternativesText.optionName(index),
  })),
  { choice: "abstention" as const, label: t("session.rollCall.abstention") },
  { choice: "not_voting" as const, label: t("session.rollCall.notVoting") },
]);
watch(
  ballots,
  (list) => {
    if (!rollCall.value) return;
    const byMember = new Map(list.map((ballot) => [ballot.memberId, ballot]));
    const tally = rollCallCounts(
      rollCallList.value.map((voter) => {
        const ballot = byMember.get(voter.memberId);
        return {
          choice: ballot?.choice ?? "not_voting",
          option: ballot?.option ?? null,
        };
      }),
      ALTERNATIVES_OPTION_COUNT,
    );
    counts.value = tally.options;
    abstentions.value = tally.abstentions;
    serverUndecided.value = null;
  },
  { deep: true },
);
// A correction of the pinned headcount (same id: ERR-1's reload after
// roll_call_mismatch, or another Mesa device) drops the ballots of
// delegations that no longer vote: no row shows them and the server would
// refuse them on every retry. A newer count leaves the rows alone (they come
// from the pinned one) and the form offers to call it (rollCallStale).
watch(rollCallList, (voters) => {
  if (voters.length === 0) return;
  const kept = sessionRollCallKept(ballots.value, voters);
  if (kept !== ballots.value) ballots.value = kept;
});
const rollCallStale = computed(
  () =>
    rollCall.value &&
    ballots.value.length > 0 &&
    sessionRollCallStale(calledFrom.value, session.voteHeadcount.value),
);
/**
 * «Pasar lista con el nuevo»: the latest count becomes the roll's; marks of
 * delegations still voting stay, new ones start unmarked (the counts follow
 * the ballots' watch).
 */
function recallRoll(): void {
  const latest = session.voteHeadcount.value;
  if (!latest) return;
  calledFrom.value = latest.id;
  // A refusal worked out on the old count no longer holds: its base changed
  // even when no mark is dropped (and the ballots' watch does not run).
  serverUndecided.value = null;
  ballots.value = sessionRollCallKept(
    ballots.value,
    rollCallVoters(latest.entries),
  );
}
watch(method, (value) => {
  if (value !== "roll_call") {
    ballots.value = [];
    calledFrom.value = null;
  }
  if (value !== "secret") reveal.value = null;
});

// A secret vote announced on screen (user's decision of 2026-11-21) ----------

/**
 * How the room follows a secret vote's count, as in every vote form: at
 * the end with the result, or ballot by ballot, each option's tile and the
 * blank and invalid ones. Nothing is counted, nor announced, until the Mesa
 * picks one; only from the console of an open session.
 */
const reveal = ref<LiveTallyReveal | null>(null);
const revealOffered = computed(
  () => method.value === "secret" && session.inSession.value,
);
const revealPending = computed(() => revealOffered.value && !reveal.value);
const liveCount = computed(
  () => revealOffered.value && reveal.value === "live",
);
/**
 * The last ballot added or taken back, said once to screen readers with
 * whose it is («Alternativa A: 5, uno más»), never a bare count, as in
 * ElectionFields (E-123).
 */
const spoken = ref("");
type TileKey = number | "blank" | "invalid";
/**
 * The ballots added, in order, so «Deshacer el último» takes the last one
 * back, as in every live count (M-118, E-128); none in the other mode, nor
 * after the counts start again.
 */
const history = ref<TileKey[]>([]);
watch(liveCount, () => {
  spoken.value = "";
  history.value = [];
});
/** One tile per option, then the blank and invalid ballots: keys 1 to 4. */
const liveTiles = computed(() => [
  ...counts.value.map((count, index) => ({
    key: index as TileKey,
    label: alternativesText.optionName(index),
    count,
  })),
  {
    key: "blank" as TileKey,
    label: t("amendment.vote.blank"),
    count: blank.value,
  },
  {
    key: "invalid" as TileKey,
    label: t("amendment.vote.invalid"),
    count: invalid.value,
  },
]);
function tileCount(key: TileKey): number {
  if (key === "blank") return blank.value;
  if (key === "invalid") return invalid.value;
  return counts.value[key] ?? 0;
}
function liveBallot(action: LiveBallotAction<TileKey>): void {
  const change = liveBallotStep(history.value, action);
  if (!change) return;
  history.value = change.history;
  addBallot(change.key, change.step);
}
function addLiveBallot(key: TileKey): void {
  liveBallot({ type: "add", key });
}
function removeLiveBallot(key: TileKey): void {
  liveBallot({ type: "remove", key, count: tileCount(key) });
}
function undoLiveBallot(): void {
  liveBallot({ type: "undo" });
}
function addBallot(index: TileKey, step: 1 | -1): void {
  let next: number;
  let name: string;
  if (index === "blank") {
    next = Math.max(0, blank.value + step);
    blank.value = next;
    name = t("amendment.vote.blank");
  } else if (index === "invalid") {
    next = Math.max(0, invalid.value + step);
    invalid.value = next;
    name = t("amendment.vote.invalid");
  } else {
    const all = [...counts.value];
    next = Math.max(0, (all[index] ?? 0) + step);
    all[index] = next;
    counts.value = all;
    name = alternativesText.optionName(index);
  }
  serverUndecided.value = null;
  spoken.value = t(
    step === 1 ? "session.election.countUp" : "session.election.countDown",
    { name, count: next },
  );
}
/**
 * What the projection shows while the secret vote is counted: each
 * option's amendments by id, which the projection names in its own
 * language (it may run in another one than this console). Once one of its
 * amendments is decided elsewhere it announces nothing, so the watch below
 * sends null once and the 15 s repeat stops (CON-12).
 */
const announcement = computed<LiveTally | null>(() => {
  if (!open.value || !revealOffered.value || !reveal.value || decided.value) {
    return null;
  }
  return {
    subject: { type: "decision", id: null },
    question: null,
    group: {
      kind: "alternatives",
      options: options.value.map((ids) => [...ids]),
    },
    method: "secret",
    reveal: reveal.value,
    counts:
      reveal.value === "live"
        ? { inFavor: 0, against: 0, blank: blank.value, invalid: invalid.value }
        : null,
    options: reveal.value === "live" ? [...counts.value] : null,
    present: base.value.shown,
    majority: majority.value,
  };
});
let tallyShown = false;
watch(
  announcement,
  (tally) => {
    if (tally) {
      session.pushTally(tally);
      tallyShown = true;
    } else if (tallyShown) {
      session.pushTally(null);
      tallyShown = false;
    }
  },
  { deep: true },
);
// The server keeps it in memory for 90 s: sent again while counting, but
// not while the vote is being recorded (sessionTallyRepeatDue, as in
// VoteFields and ElectionFields), at most one repeat skipped in a row.
let repeatSkipped = false;
useIntervalFn(() => {
  if (!announcement.value) return;
  const saving = busy.value || Object.values(session.busy.value).some(Boolean);
  if (!sessionTallyRepeatDue({ busy: saving, skippedLast: repeatSkipped })) {
    repeatSkipped = true;
    return;
  }
  repeatSkipped = false;
  session.pushTally(announcement.value);
}, 15_000);
onBeforeUnmount(() => {
  if (tallyShown) session.pushTally(null);
});

function resetCounts(): void {
  history.value = [];
  ballots.value = [];
  calledFrom.value = null;
  reveal.value = null;
  counts.value = Array.from({ length: ALTERNATIVES_OPTION_COUNT }, () => 0);
  abstentions.value = 0;
  blank.value = 0;
  invalid.value = 0;
  serverUndecided.value = null;
}

const ids = computed(() => session.alternativesDialog.ids);
/**
 * Its amendments decided meanwhile from elsewhere (another console, the
 * control sheet): the form goes, which ends its count on the projection,
 * and only the amendments' statuses are left, as in SessionVoteDialog
 * (CON-12). None while this dialog records the vote: those are its own.
 */
const decidedIds = computed<string[]>(() =>
  recording.value
    ? []
    : sessionAlternativesDecided(ids.value, session.byId.value),
);
const decided = computed(() => decidedIds.value.length > 0);
/** One decided amendment's code and status, as the queue names them. */
function decidedEntry(id: string): string {
  const status = session.byId.value.get(id)!.status;
  return `${session.label(id)} · ${t(statusLabelKey("amendment", status))}`;
}
const decidedLine = computed(() =>
  decidedIds.value.map(decidedEntry).join(", "),
);
const options = computed(() =>
  Array.from({ length: ALTERNATIVES_OPTION_COUNT }, (_, index) =>
    ids.value.filter((id) => choice.value[id] === index),
  ),
);
const unassigned = computed(() =>
  ids.value.filter((id) => choice.value[id] == null),
);
const ready = computed(
  () =>
    unassigned.value.length === 0 &&
    options.value.every((option) => option.length > 0),
);

/** Amendments of one option that collide with each other: worth a look. */
const collisions = computed(() =>
  options.value.flatMap((option, index) => {
    const pairs: string[] = [];
    for (let i = 0; i < option.length; i++) {
      for (let j = i + 1; j < option.length; j++) {
        const a = session.byId.value.get(option[i]!);
        const b = session.byId.value.get(option[j]!);
        if (a && b && amendmentsMeet(a.ops, b.ops)) {
          pairs.push(
            t("session.alternatives.collision", {
              option: alternativesText.optionName(index),
              a: session.label(a.id),
              b: session.label(b.id),
            }),
          );
        }
      }
    }
    return pairs;
  }),
);

const onScreen = computed(
  () =>
    session.roomAlternatives.value !== null &&
    sameAlternatives(session.roomAlternatives.value, options.value),
);
/** Options on screen split otherwise: the server would refuse the vote. */
const splitDiffers = computed(() =>
  alternativesSplitConflict(session.roomAlternatives.value, options.value),
);

const majority = computed(() =>
  session.document.value
    ? amendmentVoteMajority(session.document.value.kind)
    : "simple",
);
/**
 * The members present, never typed, as in every vote form (M-118, user's
 * decision of 2026-11-18): a roll call's voters (those of the headcount it
 * is called from), else the latest count's figure; the preview counts on
 * what the server will store (sessionAlternativesBase), and the form sends
 * none.
 */
const rollCallPresent = computed(() =>
  sessionRollCallPresent(method.value, rollCallHeadcount.value),
);
const base = computed(() =>
  sessionAlternativesBase({
    method: method.value,
    rollCallPresent: rollCallPresent.value,
    headcount: session.voteHeadcount.value,
    settings: session.settings.value,
  }),
);
const onPresent = computed(
  () => session.settings.value.denominator === "present",
);
const now = useAppNow();
/** When the latest count was taken, with its day when not today (Madrid). */
const taken = computed(() =>
  session.voteHeadcount.value
    ? formatMoment(session.voteHeadcount.value.takenAt, {
        locale: locale.value,
        now: now.value,
      })
    : null,
);
/** What the form says about the base of majorities, as VoteFields. */
const presentNote = computed<string | null>(() => {
  if (!onPresent.value) return null;
  const headcount = session.voteHeadcount.value;
  if (headcount === undefined) return t("session.vote.presentFromHeadcount");
  if (headcount === null || !taken.value) return null;
  const { text, today } = taken.value;
  const from = today
    ? t("session.vote.presentFromCount", { time: text })
    : t("session.vote.presentFromCountDay", { moment: text });
  return `${from} ${t("session.alternatives.presentFixed")}`;
});
/** The count is from another day: the same line, with a warning icon. */
const otherDay = computed(
  () => presentNote.value !== null && taken.value?.today === false,
);
/** Warnings that never block: no headcount yet, or one without quorum. */
const headcountWarning = computed<string | null>(() => {
  const headcount = session.voteHeadcount.value;
  if (!onPresent.value || headcount === undefined) return null;
  if (headcount === null) return t("session.alternatives.noHeadcount");
  return headcount.quorum
    ? null
    : t("session.vote.headcountNoQuorum", {
        present: headcount.present,
        required: headcount.required,
      });
});
const outcome = computed(() =>
  computeAlternativesOutcome(
    {
      options: counts.value,
      abstentions: method.value === "secret" ? 0 : abstentions.value,
      blank: method.value === "secret" ? blank.value : 0,
      invalid: method.value === "secret" ? invalid.value : 0,
      present: base.value.counted,
    },
    majority.value,
    session.settings.value,
  ),
);
const counted = computed(
  () =>
    counts.value.some((value) => value > 0) ||
    abstentions.value + blank.value + invalid.value > 0,
);
/** No option wins: the Mesa chooses what happens. */
const undecided = computed<"tie" | "short" | null>(
  () =>
    serverUndecided.value ?? (counted.value ? outcome.value.undecided : null),
);
const preview = computed(() => {
  if (!counted.value) return null;
  if (outcome.value.inconsistent) return t("session.alternatives.inconsistent");
  if (outcome.value.winner !== null) {
    return t(
      winnerOutcome.value === "keep"
        ? "session.alternatives.winsPreviewKeep"
        : "session.alternatives.winsPreview",
      { letter: alternativeLetter(outcome.value.winner) },
    );
  }
  return outcome.value.undecided === "short"
    ? t("session.alternatives.shortPreview", {
        threshold: outcome.value.threshold ?? 0,
      })
    : t("session.alternatives.tiePreview");
});

function assign(id: string, index: number): void {
  choice.value = { ...choice.value, [id]: index };
  serverUndecided.value = null;
}

async function project(): Promise<void> {
  await session.projectAlternatives(options.value);
}

async function record(tieResolution?: AlternativesTieResolution) {
  if (!ready.value || busy.value || decided.value) return;
  busy.value = true;
  recording.value = true;
  let recorded = false;
  try {
    const result = await session.voteAlternatives({
      method: method.value,
      options: options.value.map((ids, index) => ({
        ids,
        count: counts.value[index] ?? 0,
      })),
      abstentions: abstentions.value,
      blank: blank.value,
      invalid: invalid.value,
      note: note.value.trim() || null,
      tieResolution,
      winnerOutcome: winnerOutcome.value,
      ballots: rollCall.value ? ballots.value : undefined,
      rollCallHeadcountId: rollCall.value
        ? (calledFrom.value ?? session.voteHeadcount.value?.id)
        : undefined,
    });
    recorded = result.ok;
    if (result.ok) {
      open.value = false;
    } else if (result.undecided) {
      serverUndecided.value = result.undecided;
    }
  } finally {
    busy.value = false;
    // Refused or failed: a decision made elsewhere shows its line again.
    if (!recorded) recording.value = false;
  }
}

// Counted votes, ballots or a roll call under way are not lost by a stray
// Escape or click outside; the X and «Cancelar» ask first (E-127). Once
// decided from elsewhere the count has already gone, so the dialog closes
// without asking, as SessionVoteDialog does.
const { onDismiss, onOpenUpdate } = useDirtyDialog({
  open,
  dirty: () =>
    !decided.value &&
    sessionAlternativesCounted({
      counts: counts.value,
      abstentions: abstentions.value,
      blank: blank.value,
      invalid: invalid.value,
      ballots: ballots.value,
    }),
  question: () => ({
    title: t("session.discard.voteTitle"),
    description: t("session.discard.voteDescription"),
  }),
  confirm: session.confirm,
});

/** The options an amendment may go to, each named with its code. */
function optionItems(id: string) {
  return Array.from({ length: ALTERNATIVES_OPTION_COUNT }, (_, index) => {
    const name = alternativesText.optionName(index);
    return {
      value: String(index),
      label: name,
      ariaLabel: `${session.label(id)}: ${name}`,
      color: "primary" as const,
    };
  });
}

function amendmentLine(id: string): string {
  const amendment = session.byId.value.get(id);
  const authors =
    amendment?.authors.map((author) => author.acronym).join(", ") ?? "";
  return authors ? `${session.label(id)} · ${authors}` : session.label(id);
}
</script>

<template>
  <UModal
    :open="open"
    :dismissible="false"
    :title="t('session.alternatives.title')"
    :description="t('session.alternatives.description')"
    :ui="{ content: 'sm:max-w-3xl' }"
    @update:open="onOpenUpdate"
    @close:prevent="onDismiss"
  >
    <template #body>
      <UAlert
        v-if="decided"
        color="neutral"
        variant="subtle"
        icon="i-lucide-gavel"
        role="status"
        :title="decidedLine"
      />
      <div v-else class="space-y-5">
        <!-- 1. The options -->
        <section class="space-y-2">
          <h3 class="text-highlighted text-sm font-medium">
            {{ t("session.alternatives.optionsTitle") }}
          </h3>
          <ul class="border-default divide-default divide-y rounded-lg border">
            <li
              v-for="id in ids"
              :key="id"
              class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
            >
              <span class="text-highlighted min-w-0 font-medium">
                <AmendmentCodeLinks :ids="[id]" :label-of="amendmentLine" />
              </span>
              <!-- One option per amendment: a radio group named by its code,
                   each option said with it (M-118, E-128). -->
              <SessionChoiceRadios
                class="w-full sm:w-auto"
                :label="session.label(id)"
                :items="optionItems(id)"
                :model-value="choice[id] == null ? null : String(choice[id])"
                @update:model-value="
                  (value) => value !== null && assign(id, Number(value))
                "
              />
            </li>
          </ul>
          <div class="grid gap-2 sm:grid-cols-2">
            <div
              v-for="(option, index) in options"
              :key="index"
              class="border-default rounded-lg border px-3 py-2 text-sm"
            >
              <p class="text-highlighted font-semibold">
                {{ alternativesText.optionName(index) }}
              </p>
              <p class="text-muted">
                {{
                  option.length > 0
                    ? option.map((id) => session.label(id)).join(", ")
                    : t("session.alternatives.emptyOption")
                }}
              </p>
            </div>
          </div>
          <UAlert
            v-if="collisions.length > 0"
            color="warning"
            variant="subtle"
            icon="i-lucide-git-compare"
            :title="t('session.alternatives.collisionsTitle')"
            :description="collisions.join(' · ')"
          />
          <div
            v-if="session.inControl.value"
            class="flex flex-wrap items-center gap-2"
          >
            <UButton
              size="sm"
              color="neutral"
              variant="outline"
              icon="i-lucide-monitor-up"
              :label="
                onScreen
                  ? t('session.alternatives.onScreen')
                  : t('session.alternatives.project')
              "
              :disabled="!ready || onScreen"
              @click="project"
            />
          </div>
          <template v-else-if="onScreen">
            <!-- Without the control, only what the room sees. -->
            <UBadge
              color="neutral"
              variant="subtle"
              icon="i-lucide-monitor"
              :label="t('session.alternatives.onScreen')"
            />
          </template>
          <p
            v-if="splitDiffers"
            class="text-warning flex items-start gap-1.5 text-sm"
            role="status"
          >
            <UIcon
              name="i-lucide-monitor-x"
              class="mt-0.5 size-4 shrink-0"
              aria-hidden="true"
            />
            {{ t("session.alternatives.errors.splitChanged") }}
          </p>
        </section>

        <!-- 2. The votes -->
        <section class="space-y-3">
          <h3 class="text-highlighted text-sm font-medium">
            {{ t("session.alternatives.countsTitle") }}
          </h3>
          <URadioGroup
            v-model="winnerOutcome"
            :legend="t('session.alternatives.winnerOutcome')"
            :items="[
              {
                value: 'approve',
                label: t('session.alternatives.winnerApprove'),
              },
              {
                value: 'keep',
                label: t('session.alternatives.winnerKeep'),
              },
            ]"
          />
          <UFormField :label="t('session.alternatives.method')">
            <USelect
              v-model="method"
              :items="
                methods.map((value) => ({
                  value,
                  label: t(`session.enums.voteMethod.${value}`),
                }))
              "
              class="w-full sm:w-64"
            />
          </UFormField>
          <!-- A secret vote in the console: how the room follows the count. -->
          <div v-if="revealOffered" class="space-y-2">
            <URadioGroup
              :model-value="reveal ?? undefined"
              :legend="t('session.vote.reveal.label')"
              :items="[
                {
                  value: 'end',
                  label: t('session.vote.reveal.end'),
                  description: t('session.vote.reveal.endHint'),
                },
                {
                  value: 'live',
                  label: t('session.vote.reveal.live'),
                  description: t('session.vote.reveal.liveHint'),
                },
              ]"
              variant="card"
              :ui="{ fieldset: 'grid gap-2 sm:grid-cols-2' }"
              @update:model-value="
                (value) => (reveal = value as LiveTallyReveal)
              "
            />
            <p v-if="revealPending" class="text-muted text-sm">
              {{ t("session.vote.reveal.pending") }}
            </p>
            <p v-else-if="!session.inControl.value" class="text-muted text-xs">
              {{ t("session.vote.reveal.notProjected") }}
            </p>
          </div>
          <!-- Counted live: one tile per option and per blank or invalid
               ballot, with the keys and «Deshacer el último» of every live
               count (M-118, E-128). -->
          <SessionLiveTallyTiles
            v-if="liveCount"
            :tiles="liveTiles"
            :spoken="spoken"
            :can-undo="history.length > 0"
            @add="addLiveBallot"
            @remove="removeLiveBallot"
            @undo="undoLiveBallot"
          />
          <template v-else-if="rollCall">
            <!-- A registered vote: each delegation of the headcount the roll
                 is called from. -->
            <SessionRollCallBallots
              v-model="markedBallots"
              :voters="rollCallList"
              :choices="rollCallChoices"
              :stale="rollCallStale"
              @recall="recallRoll"
            />
          </template>
          <UAlert
            v-else-if="method === 'roll_call'"
            color="warning"
            variant="subtle"
            icon="i-lucide-users-round"
            :description="t('session.rollCall.errors.headcountRequired')"
          />
          <div
            v-else-if="!revealPending"
            class="grid grid-cols-2 gap-3 sm:grid-cols-4"
          >
            <UFormField
              v-for="(_, index) in counts"
              :key="index"
              :label="alternativesText.optionName(index)"
            >
              <UInputNumber
                :model-value="counts[index] ?? 0"
                :min="0"
                :max="100000"
                class="w-full"
                @update:model-value="
                  (value) => {
                    counts[index] = value ?? 0;
                    serverUndecided = null;
                  }
                "
              />
            </UFormField>
            <template v-if="method === 'secret'">
              <UFormField :label="t('amendment.vote.blank')">
                <UInputNumber
                  v-model="blank"
                  :min="0"
                  :max="100000"
                  class="w-full"
                />
              </UFormField>
              <UFormField :label="t('amendment.vote.invalid')">
                <UInputNumber
                  v-model="invalid"
                  :min="0"
                  :max="100000"
                  class="w-full"
                />
              </UFormField>
            </template>
            <UFormField v-else :label="t('amendment.vote.abstentions')">
              <UInputNumber
                v-model="abstentions"
                :min="0"
                :max="100000"
                class="w-full"
              />
            </UFormField>
          </div>
          <!-- Who votes comes from the latest headcount (or the roll call's
               voters), never typed here (M-118), as in every vote form. -->
          <template v-if="!revealPending">
            <dl class="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div class="border-default rounded-lg border px-3 py-2">
                <dt class="text-muted text-xs">
                  {{ t("session.vote.present") }}
                </dt>
                <dd class="text-highlighted text-lg font-semibold tabular-nums">
                  {{ base.shown ?? "—" }}
                </dd>
              </div>
            </dl>
            <!-- A count from another day: the same line, with a warning icon
                 and a hint to count again. It never blocks the vote. -->
            <p
              v-if="presentNote && otherDay"
              class="text-default flex items-start gap-1.5 text-xs"
            >
              <UIcon
                name="i-lucide-calendar-clock"
                class="text-warning mt-px size-3.5 shrink-0"
                aria-hidden="true"
              />
              <span>
                {{ presentNote }} {{ t("session.vote.headcountOtherDay") }}
              </span>
            </p>
            <p v-else-if="presentNote" class="text-muted text-xs">
              {{ presentNote }}
            </p>
            <UAlert
              v-if="headcountWarning"
              color="warning"
              variant="subtle"
              icon="i-lucide-users-round"
              :description="headcountWarning"
            />
          </template>
          <UFormField :label="t('session.alternatives.note')">
            <UTextarea v-model="note" :rows="2" class="w-full" autoresize />
          </UFormField>
          <p
            v-if="preview"
            class="text-sm font-medium"
            :class="
              outcome.inconsistent || undecided
                ? 'text-warning'
                : 'text-success'
            "
            aria-live="polite"
          >
            {{ preview }}
            <template v-if="majority !== 'simple'">
              · {{ t(`session.enums.majority.${majority}`) }}
            </template>
          </p>
          <UAlert
            v-if="undecided"
            color="warning"
            variant="subtle"
            icon="i-lucide-scale"
            :title="
              undecided === 'short'
                ? t('session.alternatives.shortTitle')
                : t('session.alternatives.tieTitle')
            "
            :description="t('session.alternatives.undecidedDescription')"
          />
        </section>
      </div>
    </template>
    <template #footer="{ close }">
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton
          color="neutral"
          variant="ghost"
          :label="t('common.cancel')"
          @click="close"
        />
        <template v-if="undecided && !decided">
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-rotate-ccw"
            :label="t('session.alternatives.repeat')"
            @click="resetCounts"
          />
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-pause"
            :label="t('session.alternatives.noEffect')"
            :loading="busy"
            :disabled="!ready || outcome.inconsistent"
            @click="record('no_effect')"
          />
          <UButton
            color="error"
            icon="i-lucide-x"
            :label="t('session.alternatives.rejectAll')"
            :loading="busy"
            :disabled="!ready || outcome.inconsistent"
            @click="record('reject_all')"
          />
        </template>
        <UButton
          v-else
          color="primary"
          icon="i-lucide-check"
          :label="t('session.alternatives.record')"
          :loading="busy"
          :disabled="decided || !ready || !counted || outcome.inconsistent"
          @click="record()"
        />
      </div>
    </template>
  </UModal>
</template>
