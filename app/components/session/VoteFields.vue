<script setup lang="ts">
import type {
  HeadcountDto,
  LiveTallyReveal,
  VoteInput,
} from "~~/shared/types/api";
import {
  MAJORITIES,
  VOTE_METHODS,
  type AssemblySettings,
  type VoteMethod,
} from "~~/shared/constants/domain";
import { VOTE_NOTE_MAX_LENGTH } from "~~/shared/constants/vote";
import {
  sessionFillPresent,
  sessionRollCallHeadcount,
  sessionRollCallKept,
  sessionRollCallStale,
  sessionVoteOutcome,
} from "~/composables/session/sessionModel";
import { useOptionalSessionConsole } from "~/composables/session/useSessionConsole";
import {
  sessionLiveTally,
  sessionPendingTallyVote,
  sessionRevealAllowed,
  sessionTallyRepeatDue,
  type LiveTallyAnnounce,
} from "~/composables/session/liveTally";
import {
  ballotKeysOf,
  foreignBallotKeys,
  SECRET_BALLOT_KEYS,
  type BallotKey,
} from "~~/shared/utils/votes";
import {
  rollCallCounts,
  rollCallVoters,
  type RollCallVoter,
  type VoteBallotInput,
} from "~~/shared/utils/rollCall";
import { liveBallotStep, type LiveBallotAction } from "./-voteControls";

/**
 * Vote entry used by every session dialog: method, counts, majority and
 * note, with a live preview of the result the server will compute
 * (`computeVoteOutcome` with the assembly settings), including the tie rule
 * and counts that exceed the members present. Assent, when offered, has no
 * counts: only the method and the note are shown.
 *
 * With majorities on the members present, `headcount` is the Mesa's latest
 * count (the session dialogs open with `present` empty, so a count another
 * Mesa device takes while the form is open becomes the base): the form says
 * which count it
 * is, with its day when it is not today's (Europe/Madrid), and warns,
 * without blocking, when there is none, it lacks quorum or it is from
 * another day. An empty field counts on it, in the preview as on the server
 * (sessionFillPresent), so the field is not "optional" then.
 * Left undefined (the caller does not load counts), it only says that an
 * empty field takes the latest count, as the server does.
 *
 * Who votes is never typed here (user's decision of 2026-11-18): the
 * members present are the latest headcount's, shown read only (a vote that
 * already stores its own keeps it), and to change them the Mesa corrects
 * the count. What each voter may cast depends on the method (user's
 * decision of 2026-11-19): in favour, against or abstain by show of hands,
 * roll call or the portal; in favour, against, blank or invalid in a
 * secret vote. The members present who cast nothing are «no emitidos»,
 * worked out, not typed, whenever that base is known.
 *
 * In the session console, while the session is open, a secret vote asks
 * first how the room follows the count (user's decision of 2026-11-19):
 * «Al final, con el resultado» (the counts are typed as for any method) or
 * «En directo, papeleta a papeleta» (one tile per kind of ballot, +1 and
 * −1, the keys 1 to 4 and undo). Nothing is counted, and nothing goes on
 * screen, until the Mesa picks one; then the projection announces the vote
 * (what the dialog passes in `announce`, the method and, live, the running
 * count) through session.pushTally, again every 15 s while the form is open
 * (the server keeps it in memory only), until the form closes or leaves
 * the secret method. The control sheet and Validación have no console, so
 * they never offer it.
 */
const props = withDefaults(
  defineProps<{
    settings: Pick<AssemblySettings, "denominator" | "tieRule">;
    /** Methods offered. Assent is left out by default: it has no counts. */
    methods?: VoteMethod[];
    showMajority?: boolean;
    showNote?: boolean;
    /** The latest headcount; null when there is none yet. */
    headcount?: HeadcountDto | null;
    /**
     * What an assent vote means, shown instead of the counts. The default
     * speaks of a text («el texto queda aprobado»); a vote on something
     * else (an agenda item) says what it approves.
     */
    assentText?: string;
    /**
     * An assent may be recorded unanimous (an agenda item's vote, a
     * document's final vote): nobody objected when the Mesa asked for
     * unanimity. Otherwise it stays an assent.
     */
    unanimity?: boolean;
    /**
     * What is voted, for the projection's announcement of a secret vote
     * counted in the console (sessionLiveTally). Without it the screen
     * still announces a secret vote and its count, unnamed.
     */
    announce?: LiveTallyAnnounce | null;
    /**
     * The first count («A favor») takes the focus when the typed counts show,
     * as the dialog opens or once the method or the way of counting asks for
     * them (UXS-12): the Mesa's vote dialogs, not the admissions. Never with
     * assent, a roll call or a live count, which have no such field.
     */
    focusCounts?: boolean;
  }>(),
  {
    methods: () => VOTE_METHODS.filter((method) => method !== "assent"),
    showMajority: true,
    showNote: true,
    headcount: undefined,
    assentText: undefined,
    unanimity: false,
    announce: null,
    focusCounts: false,
  },
);

const vote = defineModel<VoteInput>({ required: true });

const { t, locale } = useI18n();
const uid = useId();

const session = useOptionalSessionConsole();
/** The form belongs to the console of an open session: it can project. */
const consoleCounts = computed(() => Boolean(session?.inSession.value));
/** A secret vote counted in the console asks how the room follows it. */
const revealOffered = computed(
  () => vote.value.method === "secret" && consoleCounts.value,
);
/** How the room follows the count; none until the Mesa picks one. */
const reveal = ref<LiveTallyReveal | null>(null);

const methodItems = computed(() =>
  props.methods.map((method) => ({
    label: t(`session.enums.voteMethod.${method}`),
    value: method,
  })),
);
const majorityItems = computed(() =>
  MAJORITIES.map((majority) => ({
    label: t(`session.enums.majority.${majority}`),
    value: majority,
  })),
);

type CountKey = BallotKey | "notCast";
/** What a voter may cast under the vote's method. */
const ballotKeys = computed(() => ballotKeysOf(vote.value.method));

function setCount(key: CountKey | "present", value: number | null | undefined) {
  const next = { ...vote.value };
  if (key === "present") {
    next.present = typeof value === "number" ? value : null;
  } else {
    next[key] = typeof value === "number" ? value : 0;
  }
  vote.value = next;
}

function setField<K extends "method" | "majority" | "note">(
  key: K,
  value: VoteInput[K],
) {
  const next = { ...vote.value, [key]: value };
  // Another method drops the ballots it does not take (blank and invalid
  // outside a secret vote, abstentions in one). Leaving a secret vote forgets
  // how the room followed it: one that turns secret again starts with no
  // mode picked, so with no ballots (the watch on revealPending), and counts
  // typed under another method never reach the screen all at once.
  if (key === "method") {
    for (const foreign of foreignBallotKeys(next.method)) next[foreign] = 0;
    if (next.method !== "secret") reveal.value = null;
    // Only a registered vote keeps each delegation's ballot; leaving it
    // forgets its pin, so a roll called again pins afresh.
    if (next.method !== "roll_call") {
      delete next.ballots;
      delete next.rollCallHeadcountId;
    }
  }
  vote.value = next;
}

// A registered vote, delegation by delegation ------------------------------------

/**
 * The headcount the roll is pinned to: set at the first mark, kept while
 * there are ballots.
 */
const pinnedId = computed(() =>
  (vote.value.ballots?.length ?? 0) > 0
    ? (vote.value.rollCallHeadcountId ?? null)
    : null,
);
/**
 * The pinned count as last seen whole, for a form without the whole list
 * (the control sheet, Validación): the latest while it is the pinned one or
 * nothing is pinned.
 */
const keptHeadcount = shallowRef<HeadcountDto | null>(null);
watch(
  () => props.headcount,
  (latest) => {
    if (
      latest &&
      latest.entries.length > 0 &&
      (!pinnedId.value || latest.id === pinnedId.value)
    ) {
      keptHeadcount.value = latest;
    }
  },
  { immediate: true },
);
const rollCallHeadcount = computed(() =>
  sessionRollCallHeadcount({
    calledFrom: pinnedId.value,
    latest: props.headcount,
    headcounts: session?.headcounts.data.value?.headcounts ?? null,
    kept: keptHeadcount.value,
  }),
);
/**
 * The voters of the headcount the roll is called from when the vote is
 * registered (user's decision of 2026-11-21; pinned at the first mark,
 * owner's decision of 2026-12-08): the rows to call. The latest until
 * then, after it the pinned one (sessionRollCallHeadcount), so a count
 * taken mid-list never changes the rows. Empty when the form has no
 * headcount with its entries: then the form asks for one, since the server
 * never takes a registered vote on typed counts.
 */
const rollCallList = computed(() =>
  vote.value.method === "roll_call" && rollCallHeadcount.value
    ? rollCallVoters(rollCallHeadcount.value.entries)
    : [],
);
const rollCall = computed(() => rollCallList.value.length > 0);
const rollCallChoices = computed(() => [
  { choice: "in_favor" as const, label: t("session.vote.inFavor") },
  { choice: "against" as const, label: t("session.vote.against") },
  { choice: "abstention" as const, label: t("session.rollCall.abstention") },
  { choice: "not_voting" as const, label: t("session.rollCall.notVoting") },
]);
/** The ballots, with the counts they give, as the server takes them. */
function setRollCallBallots(
  ballots: VoteBallotInput[],
  rollCallHeadcountId: string | undefined,
  voters: readonly RollCallVoter[] = rollCallList.value,
): void {
  const byMember = new Map(ballots.map((ballot) => [ballot.memberId, ballot]));
  const counts = rollCallCounts(
    voters.map((voter) => ({
      choice: byMember.get(voter.memberId)?.choice ?? "not_voting",
      option: null,
    })),
  );
  vote.value = {
    ...vote.value,
    ballots,
    rollCallHeadcountId,
    inFavor: counts.inFavor,
    against: counts.against,
    abstentions: counts.abstentions,
    blank: 0,
    invalid: 0,
    notCast: counts.notCast,
    present: counts.present,
  };
}
/**
 * Each row's ballot; the counts follow them. The first mark pins the latest
 * headcount.
 */
const rollCallBallots = computed<VoteBallotInput[]>({
  get: () => vote.value.ballots ?? [],
  set: (ballots) =>
    setRollCallBallots(ballots, pinnedId.value ?? props.headcount?.id),
});
// A correction of the pinned headcount (same id: ERR-1's reload after
// roll_call_mismatch, or another Mesa device) drops the ballots of
// delegations that no longer vote: no row shows them and the server would
// refuse them on every retry. A newer count leaves the rows alone (they come
// from the pinned one) and the form offers to call it (rollCallStale).
watch(rollCallList, (voters) => {
  const current = vote.value.ballots;
  if (voters.length === 0 || !current) return;
  const kept = sessionRollCallKept(current, voters);
  if (kept !== current) {
    setRollCallBallots(kept, vote.value.rollCallHeadcountId);
  }
});
const rollCallStale = computed(
  () => rollCall.value && sessionRollCallStale(pinnedId.value, props.headcount),
);
/**
 * «Pasar lista con el nuevo»: the latest count becomes the roll's; the
 * delegations still voting keep their marks, new ones start unmarked, and
 * the counts are worked out on the new rows at once (the watch above only
 * rewrites when a ballot goes).
 */
function recallRoll(): void {
  const latest = props.headcount;
  if (!latest) return;
  const voters = rollCallVoters(latest.entries);
  keptHeadcount.value = latest;
  setRollCallBallots(
    sessionRollCallKept(vote.value.ballots ?? [], voters),
    latest.id,
    voters,
  );
}

const assent = computed(() => vote.value.method === "assent");
/** An assent nobody objected to when unanimity was asked. */
const unanimous = computed({
  get: () => vote.value.unanimous === true,
  set: (value: boolean) => {
    vote.value = { ...vote.value, unanimous: value };
  },
});
/**
 * The vote as the server will count it: an empty "present" takes the latest
 * headcount's (sessionFillPresent, like the server's fillPresent).
 */
const counted = computed(() =>
  sessionFillPresent(vote.value, props.headcount, props.settings),
);
const outcome = computed(() =>
  sessionVoteOutcome(vote.value, props.settings, props.headcount),
);
const cast = computed(
  () =>
    (vote.value.inFavor ?? 0) +
    (vote.value.against ?? 0) +
    (vote.value.abstentions ?? 0) +
    (vote.value.blank ?? 0) +
    (vote.value.invalid ?? 0),
);
const onPresent = computed(() => props.settings.denominator === "present");

/**
 * Who votes: the vote's own figure when it stores one (a correction keeps
 * it), else the latest headcount's; null without either.
 */
const base = computed<number | null>(
  () => vote.value.present ?? props.headcount?.present ?? null,
);
const ballots = computed(() =>
  ballotKeys.value.reduce((sum, key) => sum + (vote.value[key] ?? 0), 0),
);
// The members present who cast nothing: «no emitidos».
watch(
  [base, ballots, assent],
  () => {
    if (assent.value || base.value === null) return;
    const value = Math.max(0, base.value - ballots.value);
    if (vote.value.notCast !== value) {
      vote.value = { ...vote.value, notCast: value };
    }
  },
  { immediate: true },
);

// A secret vote announced on screen --------------------------------------------

/**
 * «En directo» is off once ballots are entered «Al final» (they would reach
 * the screen before the result: sessionRevealAllowed); its hint says how
 * to count live instead.
 */
const revealItems = computed(() =>
  (["end", "live"] as const).map((value) => {
    const disabled = !sessionRevealAllowed(reveal.value, value, ballots.value);
    return {
      value,
      label: t(`session.vote.reveal.${value}`),
      description: t(
        disabled
          ? "session.vote.reveal.liveLocked"
          : `session.vote.reveal.${value}Hint`,
      ),
      disabled,
    };
  }),
);
function setReveal(value: LiveTallyReveal): void {
  if (!sessionRevealAllowed(reveal.value, value, ballots.value)) return;
  reveal.value = value;
}
/** The Mesa still has to say how the count is shown: nothing is counted. */
const revealPending = computed(() => revealOffered.value && !reveal.value);
// No hidden count can be recorded meanwhile, however the form got there: a
// form that mounts already secret (a dialog keeps its vote across a v-if),
// a vote that turns secret, or a session that opens with counts typed.
watch(
  revealPending,
  (pending) => {
    if (!pending) return;
    const next = sessionPendingTallyVote(vote.value);
    if (next !== vote.value) vote.value = next;
  },
  { immediate: true },
);
/** Counting ballot by ballot, which the projection follows. */
const liveCount = computed(
  () => revealOffered.value && reveal.value === "live",
);
/** The ballots added, in order, so «Deshacer» takes the last one back. */
const history = ref<BallotKey[]>([]);
/**
 * The last ballot added or taken back, said once to screen readers with
 * whose it is («En blanco: 5, uno más»), never a bare count, as in
 * ElectionFields (E-123).
 */
const spoken = ref("");
// The other mode has no tiles to undo on.
watch(reveal, () => {
  history.value = [];
  spoken.value = "";
});

function countBallot(key: BallotKey, next: number, step: 1 | -1): void {
  setCount(key, next);
  spoken.value = t(
    step === 1 ? "session.election.countUp" : "session.election.countDown",
    { name: t(`session.vote.${key}`), count: next },
  );
}
function liveBallot(action: LiveBallotAction<BallotKey>): void {
  const change = liveBallotStep(history.value, action);
  if (!change) return;
  history.value = change.history;
  const next = Math.max(0, (vote.value[change.key] ?? 0) + change.step);
  countBallot(change.key, next, change.step);
}
function addBallot(key: BallotKey): void {
  liveBallot({ type: "add", key });
}
function removeBallot(key: BallotKey): void {
  liveBallot({ type: "remove", key, count: vote.value[key] ?? 0 });
}
function undoBallot(): void {
  liveBallot({ type: "undo" });
}
/** One tile per kind of secret ballot; keys 1 to 4 (SessionLiveTallyTiles). */
const liveTiles = computed(() =>
  SECRET_BALLOT_KEYS.map((key) => ({
    key,
    label: t(`session.vote.${key}`),
    count: vote.value[key] ?? 0,
  })),
);

/**
 * What the projection shows (sessionLiveTally): null while the method is
 * not secret or no mode is picked. A change of mode sends the new
 * announcement straight away, which replaces the previous one (null first
 * would let the last result flash in between).
 */
const announcement = computed(() =>
  sessionLiveTally(vote.value, {
    counting: consoleCounts.value,
    reveal: reveal.value,
    announce: props.announce,
    present: base.value,
  }),
);
let tallyShown = false;
watch(
  announcement,
  (tally) => {
    if (!session) return;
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
// Memory only on the server (a restart forgets it, a projected result
// ends it): sent again while the form is open, but not while the console
// saves (the vote being recorded: sessionTallyRepeatDue), at most one
// repeat skipped in a row.
const TALLY_REPEAT_MS = 15_000;
let repeatSkipped = false;
useIntervalFn(() => {
  if (!session || !announcement.value) return;
  const busy = Object.values(session.busy.value).some(Boolean);
  if (!sessionTallyRepeatDue({ busy, skippedLast: repeatSkipped })) {
    repeatSkipped = true;
    return;
  }
  repeatSkipped = false;
  session.pushTally(announcement.value);
}, TALLY_REPEAT_MS);
onBeforeUnmount(() => {
  if (tallyShown) session?.pushTally(null);
});
const now = useAppNow();
/** When the latest count was taken, with its day when not today (Madrid). */
const taken = computed(() =>
  props.headcount
    ? formatMoment(props.headcount.takenAt, {
        locale: locale.value,
        now: now.value,
      })
    : null,
);
/** The count is the base of this vote: the field is empty or matches it. */
const fromCount = computed(
  () =>
    Boolean(props.headcount) &&
    (vote.value.present == null ||
      vote.value.present === props.headcount?.present),
);
/**
 * The base comes from a count taken another day: a discreet, non-blocking
 * line says so, since the room may have changed overnight.
 */
const otherDay = computed(
  () => onPresent.value && fromCount.value && taken.value?.today === false,
);
/** What the form says about the base of majorities, under the counts. */
const presentNote = computed<string | null>(() => {
  // A roll call on an older count: the stale line says a newer one exists,
  // and this note would describe the newer one under the older rows.
  if (!onPresent.value || rollCallStale.value) return null;
  const headcount = props.headcount;
  if (headcount === undefined) return t("session.vote.presentFromHeadcount");
  if (headcount === null || !taken.value) return null;
  const { text, today } = taken.value;
  if (fromCount.value) {
    return today
      ? t("session.vote.presentFromCount", { time: text })
      : t("session.vote.presentFromCountDay", { moment: text });
  }
  return today
    ? t("session.vote.presentCorrected", {
        time: text,
        present: headcount.present,
      })
    : t("session.vote.presentCorrectedDay", {
        moment: text,
        present: headcount.present,
      });
});
/** Warnings that never block: no headcount yet, or one without quorum. */
const headcountWarning = computed<string | null>(() => {
  if (!onPresent.value || props.headcount === undefined) return null;
  if (props.headcount === null) {
    return vote.value.present == null ? t("session.vote.noHeadcount") : null;
  }
  return props.headcount.quorum
    ? null
    : t("session.vote.headcountNoQuorum", {
        present: props.headcount.present,
        required: props.headcount.required,
      });
});

const resultColor = computed(() =>
  outcome.value.result === "approved"
    ? "success"
    : outcome.value.result === "rejected"
      ? "error"
      : "warning",
);
const thresholdText = computed(() =>
  (vote.value.majority ?? "simple") === "simple"
    ? t("session.vote.thresholdSimple")
    : t(
        "session.vote.threshold",
        { count: outcome.value.threshold },
        outcome.value.threshold,
      ),
);
const denominatorText = computed(() =>
  t("session.vote.denominator", {
    count: outcome.value.denominator,
    base:
      props.settings.denominator === "present" && counted.value.present != null
        ? t("session.vote.denominatorPresent")
        : t("session.vote.denominatorValid"),
  }),
);
</script>

<template>
  <div class="space-y-4">
    <div class="grid gap-4 sm:grid-cols-2">
      <UFormField :label="t('session.vote.method')" :name="`${uid}-method`">
        <USelect
          :model-value="vote.method"
          :items="methodItems"
          class="w-full"
          @update:model-value="
            (value) => setField('method', value as VoteMethod)
          "
        />
      </UFormField>
      <UFormField
        v-if="showMajority && !assent"
        :label="t('session.vote.majority')"
        :name="`${uid}-majority`"
      >
        <USelect
          :model-value="vote.majority ?? 'simple'"
          :items="majorityItems"
          class="w-full"
          @update:model-value="
            (value) => setField('majority', value as VoteInput['majority'])
          "
        />
      </UFormField>
    </div>

    <!-- A secret vote in the console: how the room follows the count, to
         pick before counting. -->
    <div v-if="revealOffered" class="space-y-2">
      <URadioGroup
        :model-value="reveal ?? undefined"
        :legend="t('session.vote.reveal.label')"
        :items="revealItems"
        value-key="value"
        variant="card"
        :ui="{ fieldset: 'grid gap-2 sm:grid-cols-2' }"
        class="w-full"
        @update:model-value="(value) => setReveal(value as LiveTallyReveal)"
      />
      <p v-if="revealPending" class="text-muted text-sm">
        {{ t("session.vote.reveal.pending") }}
      </p>
      <p
        v-else-if="session && !session.inControl.value"
        class="text-muted text-xs"
      >
        {{ t("session.vote.reveal.notProjected") }}
      </p>
    </div>

    <template v-if="assent">
      <p class="text-muted text-sm">
        {{ assentText ?? t("session.vote.assentNoCount") }}
      </p>
      <UCheckbox
        v-if="unanimity"
        v-model="unanimous"
        :label="t('session.itemVote.unanimous')"
        :description="t('session.itemVote.unanimousHint')"
      />
    </template>

    <fieldset v-else-if="!revealPending" class="space-y-3">
      <legend class="text-highlighted mb-2 text-sm font-medium">
        {{ t("session.vote.counts") }}
      </legend>

      <!-- A secret vote counted live: one tile per ballot, the room sees
           the count as it goes. -->
      <SessionLiveTallyTiles
        v-if="liveCount"
        :tiles="liveTiles"
        :spoken="spoken"
        :can-undo="history.length > 0"
        :keys-hint="t('session.vote.liveCountHintKeys')"
        @add="addBallot"
        @remove="removeBallot"
        @undo="undoBallot"
      />

      <template v-else-if="rollCall">
        <!-- A registered vote: each delegation of the headcount the roll is
             called from. -->
        <SessionRollCallBallots
          v-model="rollCallBallots"
          :voters="rollCallList"
          :choices="rollCallChoices"
          :stale="rollCallStale"
          @recall="recallRoll"
        />
      </template>
      <UAlert
        v-else-if="vote.method === 'roll_call'"
        color="warning"
        variant="subtle"
        icon="i-lucide-users-round"
        :description="t('session.rollCall.errors.headcountRequired')"
      />

      <div
        v-else
        :class="[
          'grid grid-cols-2 gap-3',
          ballotKeys.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-4',
        ]"
      >
        <UFormField
          v-for="(key, index) in ballotKeys"
          :key="key"
          :label="t(`session.vote.${key}`)"
          :name="`${uid}-${key}`"
        >
          <!-- Nuxt UI focuses it after a tick, once Reka's dialog has put
               its own first focus (UXS-12). -->
          <UInputNumber
            :model-value="vote[key] ?? 0"
            :min="0"
            :max="100000"
            :autofocus="focusCounts && index === 0"
            class="w-full"
            @update:model-value="(value) => setCount(key, value)"
          />
        </UFormField>
      </div>

      <!-- Who votes comes from the latest headcount, never typed here; the
           members present who cast nothing are «no emitidos». -->
      <dl class="grid grid-cols-2 gap-3 text-sm">
        <div class="border-default rounded-lg border px-3 py-2">
          <dt class="text-muted text-xs">{{ t("session.vote.present") }}</dt>
          <dd class="text-highlighted text-lg font-semibold tabular-nums">
            {{ base ?? "—" }}
          </dd>
        </div>
        <div
          v-if="base !== null"
          class="border-default rounded-lg border px-3 py-2"
        >
          <dt class="text-muted text-xs">
            {{ t("session.vote.notCastAuto") }}
          </dt>
          <dd class="text-highlighted text-lg font-semibold tabular-nums">
            {{ vote.notCast ?? 0 }}
          </dd>
        </div>
        <UFormField
          v-else
          :label="t('session.vote.notCast')"
          :name="`${uid}-not-cast`"
        >
          <UInputNumber
            :model-value="vote.notCast ?? 0"
            :min="0"
            :max="100000"
            class="w-full"
            @update:model-value="(value) => setCount('notCast', value)"
          />
        </UFormField>
      </dl>
      <p class="text-muted text-xs">{{ t("session.vote.presentFixed") }}</p>
      <!-- A count from another day: the same line, with a warning icon and
           a hint to count again. It never blocks the vote. -->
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
    </fieldset>

    <UFormField
      v-if="showNote"
      :label="t('session.vote.note')"
      :name="`${uid}-note`"
    >
      <UTextarea
        :model-value="vote.note ?? ''"
        :rows="2"
        autoresize
        :maxlength="VOTE_NOTE_MAX_LENGTH"
        class="w-full"
        @update:model-value="(value) => setField('note', String(value ?? ''))"
      />
    </UFormField>

    <div
      v-if="!assent && !revealPending"
      class="border-default bg-elevated/40 space-y-2 rounded-lg border p-3"
      aria-live="polite"
      aria-atomic="true"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-muted text-sm font-medium">
          {{ t("session.vote.previewTitle") }}
        </span>
        <UBadge
          :color="resultColor"
          variant="solid"
          size="lg"
          :label="t(`session.vote.result.${outcome.result}`)"
        />
      </div>
      <p class="text-default text-sm">
        {{ thresholdText }} ·
        {{ t("session.vote.cast", { count: cast }, cast) }}
      </p>
      <p class="text-muted text-xs">{{ denominatorText }}</p>
      <UAlert
        v-if="outcome.result === 'tie'"
        color="warning"
        variant="subtle"
        icon="i-lucide-scale"
        :title="t('session.vote.tieTitle')"
        :description="t('session.vote.tieRepeat')"
      />
      <p
        v-else-if="
          (vote.majority ?? 'simple') === 'simple' &&
          (vote.inFavor ?? 0) === (vote.against ?? 0)
        "
        class="text-muted text-xs"
      >
        {{ t("session.vote.tieRejected") }}
      </p>
      <UAlert
        v-if="outcome.inconsistent"
        color="error"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        :title="t('session.vote.inconsistentTitle')"
        :description="t('session.vote.inconsistent')"
      />
    </div>
  </div>
</template>
