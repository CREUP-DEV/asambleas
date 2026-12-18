<script setup lang="ts">
import {
  defaultVoteMethod,
  voteMethodsFor,
  voteTextKey,
} from "~~/shared/utils/votes";
import type { VoteInput } from "~~/shared/types/api";
import type { VoteMethod } from "~~/shared/constants/domain";
import { VOTE_QUESTION_MAX_LENGTH } from "~~/shared/constants/vote";
import {
  isSessionFinalVoteReady,
  sessionElectionCandidates,
  sessionElectionOfVenues,
  sessionEmptyVote,
  sessionFinalVoteResult,
  sessionItemVotePlan,
  sessionItemVotes,
  sessionVoteOutcome,
} from "~/composables/session/sessionModel";
import {
  itemVoteSeenHolds,
  newestItemVoteId,
} from "~~/shared/utils/controlSheet";
import { useSessionConsole } from "~/composables/session/useSessionConsole";
import type { LiveTallyAnnounce } from "~/composables/session/liveTally";
import { useVoteBaseText } from "~/composables/session/useVoteBaseText";
import {
  isTypingInField,
  sessionElectionCounted,
  sessionVoteCounted,
} from "~/composables/session/dirtyDialog";
import type { ComponentPublicInstance } from "vue";
import { useDirtyDialog } from "~/composables/session/useDirtyDialog";
import { seenVoteReader } from "./-seenVote";
import {
  assentElectionRecord,
  computeElectionOutcome,
  defaultElectionMethod,
  electionMethodAllowed,
  electionRunoffRule,
  type ElectionInput,
  type ElectionRecord,
} from "~~/shared/utils/election";
import { STATUS_BOX } from "~/utils/statusTone";

/**
 * Vote on an agenda item itself (a ratification, an election), for an item
 * none of whose documents is voted. The Mesa writes what is voted («Qué se
 * vota», the item's numbered title to start with when the public reads that
 * title), which the room sees with the result, and picks the method:
 * assent, show of hands, registered or secret, and the voting portal only
 * in an AGET. The majority is simple
 * unless the Mesa picks another; an assent nobody objected to when the Mesa
 * asked for unanimity can be recorded as unanimous.
 *
 * An election (user's decisions of 2026-11-21) records candidates and
 * their votes instead of in favour and against: the Mesa sets the posts
 * (the most that may be elected), the most each ballot may mark and the
 * rule (the absolute majority with a second round, or a simple majority),
 * by secret ballot to start with; «Mostrar el recuento en la proyección»
 * beside «Es una elección» puts its count on screen as it is entered. An
 * item whose sub-items are candidacies or venues (or that holds them
 * itself) opens as an election among them
 * (sessionElectionCandidates). Among venues alone (sessionElectionOfVenues;
 * user's decision of 2026-12-09) a single venue opens by assent, which
 * records it chosen with no count (assentElectionRecord), and several as a
 * secret ballot; assent is offered only while one venue is left, so adding
 * another goes back to a secret ballot. When a second round is due, once
 * the first is recorded the dialog stays open with it prepared: the
 * candidates who go, the posts left and a simple majority.
 *
 * Like the final vote, recording takes two steps: the Mesa checks the
 * result before confirming it, so Enter never records. It records on the
 * item it opened for (the console closes it when the debate moves to
 * another item) and asks the server to put the result on screen.
 *
 * It keeps the item's newest vote it saw when it opened (CON-8,
 * newestItemVoteId; nothing while the console has not read the item votes
 * yet). When another vote is recorded on the item meanwhile (the control
 * sheet, another console), seen in the list or refused by the server (409
 * `item_vote_changed`), it says so, keeps the counts and records only after
 * «Registrar esta también». A void elsewhere never warns. A second round
 * re-bases on the first round it just recorded. After a refusal that
 * action waits until the list shows the other vote, so the dialog never
 * re-bases on the token refused. The notice is announced (role="alert")
 * and takes the focus unless the Mesa is typing in a field; acknowledging
 * it hands the focus to «Registrar votación».
 */
const session = useSessionConsole();
const { t } = useI18n();

const open = computed({
  get: () => session.itemVoteDialog.open,
  set: (value: boolean) => {
    session.itemVoteDialog.open = value;
  },
});

/** The item the dialog opened for, captured then. */
const itemId = ref<string | null>(null);
/** That item as the Mesa reads it in its agenda (number and title). */
const row = computed(() =>
  itemId.value
    ? (session.agendaRows.value.find(
        (other) => other.item.id === itemId.value,
      ) ?? null)
    : null,
);
const itemLabel = computed(() =>
  row.value
    ? numberedAgendaTitle(
        row.value.number,
        row.value.item.title,
        t("agenda.unlisted.inText"),
      )
    : "",
);
/**
 * Whether it can still be recorded: a document of the item may have turned
 * voted while the dialog was open (then the server refuses it too, and the
 * dialog says so), or the assembly may have closed.
 */
const plan = computed(() =>
  row.value
    ? sessionItemVotePlan(
        row.value,
        session.itemVotes.value,
        session.assembly.value?.status,
      )
    : null,
);
const takesVote = computed(() => plan.value?.takesVote ?? false);
const canRecord = computed(() => plan.value?.canRecord ?? false);

/** The votes on the item, voided ones too, as the console holds them. */
const itemVoteList = computed(() =>
  itemId.value ? sessionItemVotes(session.itemVotes.value, itemId.value) : [],
);
/**
 * The item's newest vote when the dialog opened (null for none), or
 * undefined while the console had not read the item votes: then nothing is
 * checked. Opened before the console had them, the dialog reads them
 * (seenVoteReader) and takes the newest once they come, so the recording
 * sends it unless that read fails.
 */
const seenVoteId = ref<string | null | undefined>(undefined);
const seenVote = seenVoteReader({
  ready: () => session.itemVotesReady.value,
  refresh: () => session.refreshItemVotes(),
  isOpen: () => open.value,
  onRead: () => {
    if (seenVoteId.value === undefined && session.itemVotesReady.value) {
      seenVoteId.value = newestItemVoteId(itemVoteList.value);
    }
  },
});
/** The server refused the recording: another vote came meanwhile. */
const serverChanged = ref(false);
/**
 * Another vote was recorded on the item since the dialog opened. A
 * computed, never state a watch writes: the dialog's own vote lands in the
 * list before record() re-bases on it, in the same microtask drain.
 */
const changedMeanwhile = computed(
  () =>
    serverChanged.value ||
    !itemVoteSeenHolds(seenVoteId.value, itemVoteList.value),
);
/**
 * The server refused the recording and the console's list (read again, or
 * kept as it was when that read failed) does not show the other vote yet:
 * re-basing now would keep the token it refused, so «Registrar esta
 * también» waits for it.
 */
const awaitingList = computed(
  () =>
    serverChanged.value &&
    itemVoteSeenHolds(seenVoteId.value, itemVoteList.value),
);
const changedAlert = useTemplateRef<ComponentPublicInstance>("changedAlert");
const voteForm = useTemplateRef<HTMLFormElement>("voteForm");
/** «Registrar esta también»: the Mesa saw the other vote and goes on. */
function acknowledgeChange(): void {
  if (awaitingList.value) return;
  seenVoteId.value = newestItemVoteId(itemVoteList.value);
  serverChanged.value = false;
  // The notice leaves: the focus goes to «Registrar votación», or to the
  // question while something else still blocks it.
  void nextTick(() => {
    // Its submit button sits in the footer, outside the form element.
    const button = document.querySelector<HTMLButtonElement>(
      'button[type="submit"][form="session-item-vote-form"]',
    );
    if (button && !button.disabled) button.focus();
    else voteForm.value?.querySelector("textarea")?.focus();
  });
}
// The notice is announced (role="alert") and, unless the Mesa is typing in
// a field, takes the focus: the confirm step it closes, or the button it
// disables, keeps none.
watch(changedMeanwhile, (now, before) => {
  if (!now || before || !open.value) return;
  void nextTick(() => {
    if (!isTypingInField(document.activeElement)) {
      (changedAlert.value?.$el as HTMLElement | undefined)?.focus();
    }
  });
});

/** Every counted method and assent; the voting portal only in an AGET. */
const methods = computed<VoteMethod[]>(() =>
  voteMethodsFor(session.assembly.value?.type, {
    methods: ["assent", "show_of_hands", "roll_call", "secret", "portal"],
  }),
);

const question = ref("");
const vote = ref<VoteInput>(sessionEmptyVote("simple"));

/** An election instead of a vote in favour or against. */
const isElection = ref(false);
function emptyElection(): ElectionInput {
  return {
    candidates: ["", ""],
    posts: 1,
    maxChoices: 1,
    rule: "absolute_runoff",
    counts: [0, 0],
    ballots: 0,
  };
}
const election = ref<ElectionInput>(emptyElection());
/**
 * «Mostrar el recuento en la proyección», beside «Es una elección» (user's
 * decision of 2026-11-21): off until the Mesa turns it on, off again for a
 * second round.
 */
const electionProjected = ref(false);
/** The first round just recorded, when the dialog prepared the second. */
const runoffFrom = ref<ElectionRecord | null>(null);
/** The item's election chooses among venues only (sessionElectionOfVenues). */
const venueElection = ref(false);
/**
 * An election is secret, by show of hands or, in an AGET, on the portal;
 * by assent too while a venue point has a single venue
 * (electionMethodAllowed, user's decision of 2026-12-09).
 */
const electionMethods = computed<VoteMethod[]>(() =>
  methods.value.filter((method) =>
    electionMethodAllowed(method, {
      venue: venueElection.value,
      candidates: election.value.candidates.length,
    }),
  ),
);
function setElectionMethod(method: VoteMethod): void {
  // Only what the method counts: blank and invalid, or abstentions.
  vote.value = {
    ...vote.value,
    method,
    inFavor: 0,
    against: 0,
    abstentions: 0,
    blank: 0,
    invalid: 0,
  };
}
watch(isElection, (on) => {
  if (on) {
    if (!electionMethods.value.includes(vote.value.method)) {
      setElectionMethod("secret");
    }
  } else {
    runoffFrom.value = null;
    electionProjected.value = false;
  }
});
// A second venue added while choosing by assent: back to a secret ballot.
watch(electionMethods, (allowed) => {
  if (isElection.value && !allowed.includes(vote.value.method)) {
    setElectionMethod("secret");
  }
});
/** An election by assent: a single venue chosen, nothing counted. */
const electionAssent = computed(
  () => isElection.value && vote.value.method === "assent",
);
// Nothing is counted, so nothing goes on screen until the result.
watch(electionAssent, (on) => {
  if (on) electionProjected.value = false;
});
const voteCount = (key: "blank" | "invalid" | "abstentions") =>
  computed({
    get: () => vote.value[key] ?? 0,
    set: (value: number) => {
      vote.value = { ...vote.value, [key]: value };
    },
  });
const electionBlank = voteCount("blank");
const electionInvalid = voteCount("invalid");
const electionAbstentions = voteCount("abstentions");
const electionOutcome = computed(() =>
  computeElectionOutcome(
    election.value,
    {
      blank: vote.value.blank ?? 0,
      invalid: vote.value.invalid ?? 0,
      present:
        vote.value.present ?? session.voteHeadcount.value?.present ?? null,
    },
    session.settings.value,
  ),
);
/** The election as it would be recorded, for the check step. */
const electionRecord = computed<ElectionRecord>(() => {
  const candidates = election.value.candidates.map((name) => name.trim());
  // By assent, as the server records it: the venue chosen, no count.
  if (electionAssent.value) {
    return assentElectionRecord({ ...election.value, candidates });
  }
  return {
    ...election.value,
    candidates,
    elected: electionOutcome.value.elected,
    runoff: electionOutcome.value.runoff,
    tie: electionOutcome.value.tie,
  };
});
/** Why the election cannot be recorded yet, if anything. */
const electionProblem = computed<string | null>(() => {
  const current = election.value;
  if (current.candidates.some((name) => name.trim().length === 0)) {
    return t("session.election.problems.names");
  }
  // By assent nothing is counted.
  if (electionAssent.value) return null;
  const total = current.counts.reduce((sum, value) => sum + value, 0);
  if (total === 0 && (vote.value.blank ?? 0) === 0) {
    return t("session.election.problems.empty");
  }
  if (
    current.counts.some((value) => value > current.ballots) ||
    total > current.ballots * current.maxChoices
  ) {
    return t("session.election.problems.ballots");
  }
  if (electionOutcome.value.inconsistent) {
    return t("session.election.inconsistent");
  }
  return null;
});
const serverTie = ref(false);
/** Second step: the result is shown for a last check before recording. */
const confirming = ref(false);
/**
 * Whether the Mesa left the question or tried to review the vote: only then
 * does an empty question show its error, so the field is never announced
 * as invalid before anyone typed. The empty question blocks recording
 * either way.
 */
const questionTouched = ref(false);
const summary = useTemplateRef<HTMLElement>("summary");
const questionId = useId();

/**
 * What a secret vote counted here announces on the projection: the item,
 * and the question only when the public reads the item's title (the
 * question may repeat it; the server drops it otherwise too).
 */
const announce = computed<LiveTallyAnnounce | null>(() => {
  if (!itemId.value) return null;
  const item = row.value?.item;
  const titlePublic =
    item !== undefined &&
    !item.unlisted &&
    !item.titleHidden &&
    item.publicTitleHidden === false;
  return {
    subject: { type: "agenda_item", id: itemId.value },
    question: titlePublic ? question.value : null,
  };
});

watch(open, (isOpen) => {
  if (!isOpen) return;
  // Filled once, when it opens: an agenda refresh never overwrites what
  // the Mesa is typing.
  itemId.value = session.itemVoteDialog.agendaItemId;
  seenVoteId.value = session.itemVotesReady.value
    ? newestItemVoteId(itemVoteList.value)
    : undefined;
  seenVote.opened();
  serverChanged.value = false;
  // The question goes to the room with the vote, so it starts with the
  // item's title only when someone who sees only what is public reads that
  // title (`publicTitleHidden`, worked out for that viewer whoever asks):
  // what the Mesa account reads itself never decides it. An item the public
  // does not get, or gets without its title (a withheld title, or one
  // carrying a document that is not public), starts empty; so does one
  // whose flag is missing.
  const item = row.value?.item;
  question.value =
    item &&
    !item.unlisted &&
    !item.titleHidden &&
    item.publicTitleHidden === false
      ? itemLabel.value.slice(0, VOTE_QUESTION_MAX_LENGTH)
      : "";
  // "Present" opens empty: the latest headcount fills it (VoteFields). The
  // method is the assembly's usual one: the portal in an AGET (ENM-12).
  vote.value = sessionEmptyVote(
    "simple",
    null,
    defaultVoteMethod(session.assembly.value?.type, methods.value),
  );
  isElection.value = false;
  election.value = emptyElection();
  electionProjected.value = false;
  // An election point opens as an election among its candidacies or venues
  // (sessionElectionCandidates), which the Mesa can still edit: a single
  // venue by assent, anything else by secret ballot (defaultElectionMethod;
  // user's decision of 2026-12-09). Set before the election turns on, so
  // the methods it offers already take assent.
  const candidates = itemId.value
    ? sessionElectionCandidates(itemId.value, session.agendaRows.value)
    : [];
  venueElection.value =
    itemId.value !== null &&
    sessionElectionOfVenues(itemId.value, session.agendaRows.value);
  if (candidates.length > 0) {
    isElection.value = true;
    election.value = {
      ...emptyElection(),
      candidates,
      counts: candidates.map(() => 0),
    };
    const start = defaultElectionMethod({
      venue: venueElection.value,
      candidates: candidates.length,
    });
    setElectionMethod(methods.value.includes(start) ? start : "secret");
  }
  runoffFrom.value = null;
  serverTie.value = false;
  confirming.value = false;
  questionTouched.value = false;
});

// Any change sends the Mesa back to the first step, and so does a new
// headcount: with "present" empty it changes the base of the result, and
// another vote recorded on the item meanwhile.
watch(
  [
    vote,
    question,
    isElection,
    election,
    () => session.voteHeadcount.value?.id,
    changedMeanwhile,
  ],
  () => {
    confirming.value = false;
  },
  { deep: true },
);

const assent = computed(() => vote.value.method === "assent");
/** An assent nobody objected to when unanimity was asked. */
const unanimous = computed({
  get: () => vote.value.unanimous === true,
  set: (value: boolean) => {
    vote.value = { ...vote.value, unanimous: value };
  },
});

// An empty "present" counts on the latest headcount, as on the server.
const outcome = computed(() =>
  sessionVoteOutcome(
    vote.value,
    session.settings.value,
    session.voteHeadcount.value,
  ),
);
/** A first round that sends someone to a second: not a rejection. */
const goesToRunoff = computed(
  () => isElection.value && (electionRecord.value.runoff?.length ?? 0) > 0,
);
const expected = computed(() =>
  isElection.value
    ? electionRecord.value.elected.length >=
      Math.min(election.value.posts, election.value.candidates.length)
      ? "approved"
      : "rejected"
    : sessionFinalVoteResult(vote.value, outcome.value),
);
const electionText = useElectionText();
const baseText = useVoteBaseText(
  vote,
  () => session.settings.value,
  () => session.voteHeadcount.value,
);
const questionMissing = computed(() => question.value.trim().length === 0);
const blocked = computed(
  () =>
    !row.value ||
    !canRecord.value ||
    changedMeanwhile.value ||
    questionMissing.value ||
    (isElection.value
      ? electionProblem.value !== null
      : !isSessionFinalVoteReady(vote.value, outcome.value)),
);

/** The method and the counts (or assent, or unanimity) in one line. */
const methodText = computed(() => {
  if (assent.value) {
    return unanimous.value
      ? t("session.itemVote.unanimous")
      : t("session.enums.approvalMethod.assent");
  }
  return `${t(`session.enums.voteMethod.${vote.value.method}`)} · ${t(
    voteTextKey(
      vote.value.method,
      "session.card.voteCounts",
      "session.card.voteCountsSecret",
    ),
    {
      inFavor: vote.value.inFavor ?? 0,
      against: vote.value.against ?? 0,
      abstentions: vote.value.abstentions ?? 0,
      blank: vote.value.blank ?? 0,
    },
  )}`;
});

/**
 * Submitting the form (button or Enter in a count) only opens the check
 * step. Recording needs the separate confirm button, so pressing Enter twice
 * never records a vote.
 */
function review(): void {
  questionTouched.value = true;
  if (blocked.value) return;
  confirming.value = true;
  void nextTick(() => summary.value?.focus());
}

/**
 * The second round, prepared in the same dialog: the candidates who go,
 * the posts left, by a simple majority, the same method and question.
 */
function prepareRunoff(first: ElectionRecord): void {
  const candidates = (first.runoff ?? []).map(
    (index) => first.candidates[index] ?? "",
  );
  const posts = Math.min(first.posts, first.candidates.length);
  const left = Math.max(
    1,
    Math.min(posts - first.elected.length, candidates.length),
  );
  election.value = {
    candidates,
    counts: candidates.map(() => 0),
    posts: left,
    // A ballot never marks more than in the first round, nor than the
    // posts left.
    maxChoices: Math.max(1, Math.min(first.maxChoices, left)),
    rule: electionRunoffRule(first.rule),
    ballots: 0,
  };
  electionProjected.value = false;
  setElectionMethod(vote.value.method);
  vote.value = { ...vote.value, note: null };
  runoffFrom.value = first;
  confirming.value = false;
}

// Counted votes, candidates' votes or a roll call under way are not lost by
// a stray Escape or click outside; the X and «Cancelar» ask first (E-127).
const { onDismiss, onOpenUpdate } = useDirtyDialog({
  open,
  dirty: () =>
    sessionVoteCounted(vote.value) ||
    (isElection.value && sessionElectionCounted(election.value)),
  question: () => ({
    title: t("session.discard.voteTitle"),
    description: t("session.discard.voteDescription"),
  }),
  confirm: session.confirm,
});

function cancelOrBack(close: () => void): void {
  if (confirming.value) confirming.value = false;
  else close();
}

/** Set from the click until the request ends, waiting for the votes included. */
const recording = ref(false);

async function record(): Promise<void> {
  const target = itemId.value;
  if (recording.value || blocked.value || !confirming.value || !target) return;
  recording.value = true;
  try {
    await recordItem(target);
  } finally {
    recording.value = false;
  }
}

async function recordItem(target: string): Promise<void> {
  // The item votes the dialog asked for on opening, so it sends what it saw.
  if (seenVoteId.value === undefined) {
    await seenVote.settled();
    if (!open.value || itemId.value !== target || blocked.value) return;
  }
  // By assent, without any count typed before the method changed.
  const elected: ElectionInput = electionAssent.value
    ? {
        ...election.value,
        posts: 1,
        maxChoices: 1,
        counts: election.value.candidates.map(() => 0),
        ballots: 0,
      }
    : election.value;
  const result = await session.recordItemVote(target, {
    question: question.value,
    vote: vote.value,
    ...(isElection.value ? { election: elected } : {}),
    expectedLatestVoteId: seenVoteId.value,
  });
  if (result.ok) {
    // Its own vote is the newest now: a second round recorded from here is
    // not refused for the first.
    seenVoteId.value = result.vote.id;
    const first = result.vote.election;
    if (first?.runoff && first.runoff.length > 0) {
      prepareRunoff(first);
      return;
    }
    open.value = false;
    return;
  }
  confirming.value = false;
  serverTie.value = result.tie;
  // The counts stay: the Mesa checks the other vote and goes on, or not.
  if (result.changed) serverChanged.value = true;
}
</script>

<template>
  <UModal
    :open="open"
    :dismissible="false"
    :content="session.menuDialogContent"
    :title="t('session.itemVote.title')"
    :description="itemLabel"
    :ui="{ content: 'sm:max-w-2xl' }"
    @update:open="onOpenUpdate"
    @close:prevent="onDismiss"
  >
    <template #body>
      <form
        v-if="row"
        id="session-item-vote-form"
        ref="voteForm"
        class="space-y-4"
        @submit.prevent="review"
      >
        <UAlert
          v-if="!takesVote"
          color="warning"
          variant="subtle"
          icon="i-lucide-file-check-2"
          :title="t('session.errors.itemHasVotedDocuments')"
        />
        <UAlert
          v-if="serverTie"
          color="warning"
          variant="subtle"
          icon="i-lucide-scale"
          :title="t('session.vote.tieTitle')"
          :description="t('session.vote.tieRepeat')"
        />
        <UAlert
          v-if="changedMeanwhile"
          ref="changedAlert"
          role="alert"
          tabindex="-1"
          class="outline-none focus-visible:ring-2 focus-visible:ring-primary"
          color="warning"
          variant="subtle"
          icon="i-lucide-copy"
          :title="t('session.itemVote.changed.title')"
          :description="t('session.itemVote.changed.description')"
          :actions="[
            {
              label: t('session.itemVote.changed.acknowledge'),
              color: 'neutral',
              variant: 'outline',
              size: 'sm',
              loading: awaitingList,
              onClick: acknowledgeChange,
            },
          ]"
        />

        <UFormField
          :label="t('session.itemVote.question')"
          :help="t('session.itemVote.questionHelp')"
          :error="
            questionTouched && questionMissing
              ? t('session.itemVote.questionRequired')
              : false
          "
          :name="questionId"
          required
        >
          <UTextarea
            v-model="question"
            :rows="2"
            autoresize
            :maxlength="VOTE_QUESTION_MAX_LENGTH"
            class="w-full"
            @blur="questionTouched = true"
          />
        </UFormField>

        <!-- An election, and whether its count goes on screen. -->
        <div class="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <USwitch
            v-model="isElection"
            :label="t('session.election.toggle')"
            :description="t('session.election.toggleHelp')"
          />
          <div
            v-if="isElection && !electionAssent && session.inSession.value"
            class="min-w-0 space-y-1"
          >
            <USwitch
              v-model="electionProjected"
              :label="t('session.election.project')"
              :description="t('session.election.projectHelp')"
            />
            <p
              v-if="electionProjected && !session.inControl.value"
              class="text-muted text-xs"
            >
              {{ t("session.vote.reveal.notProjected") }}
            </p>
          </div>
        </div>

        <template v-if="isElection">
          <UAlert
            v-if="runoffFrom"
            color="info"
            variant="subtle"
            icon="i-lucide-repeat"
            :title="t('session.election.runoffReady.title')"
            :description="
              t('session.election.runoffReady.description', {
                first: electionText.outcome(runoffFrom),
                rule: t(
                  `session.election.rules.${electionRunoffRule(runoffFrom.rule)}`,
                ),
              })
            "
          />
          <URadioGroup
            :model-value="vote.method"
            :legend="t('session.vote.method')"
            :items="
              electionMethods.map((method) => ({
                value: method,
                label: t(`session.enums.voteMethod.${method}`),
              }))
            "
            orientation="horizontal"
            @update:model-value="
              (value) => setElectionMethod(value as VoteMethod)
            "
          />
          <!-- A new form for the second round: the first round's count
               leaves the screen until the Mesa shows the new one. -->
          <SessionElectionFields
            :key="runoffFrom ? 'runoff' : 'first'"
            v-model="election"
            v-model:blank="electionBlank"
            v-model:invalid="electionInvalid"
            v-model:abstentions="electionAbstentions"
            v-model:projected="electionProjected"
            :settings="session.settings.value"
            :headcount="session.voteHeadcount.value"
            :secret="vote.method === 'secret'"
            :method="vote.method"
            :assent="electionAssent"
            :announce="announce"
          />
          <!-- A single venue by assent: no count, it is chosen (user's
               decision of 2026-12-09). -->
          <template v-if="electionAssent">
            <p class="text-muted text-sm">
              {{ t("session.election.assentText") }}
            </p>
            <UCheckbox
              v-model="unanimous"
              :label="t('session.itemVote.unanimous')"
              :description="t('session.itemVote.unanimousHint')"
            />
          </template>
          <p
            v-else-if="
              electionProblem && election.counts.some((value) => value > 0)
            "
            class="text-warning text-sm"
          >
            {{ electionProblem }}
          </p>
        </template>

        <SessionVoteFields
          v-else
          v-model="vote"
          :settings="session.settings.value"
          :headcount="session.voteHeadcount.value"
          :methods="methods"
          :assent-text="t('session.itemVote.assentText')"
          :announce="announce"
          unanimity
        />

        <div
          v-if="confirming"
          ref="summary"
          tabindex="-1"
          role="status"
          class="rounded-lg border p-3 outline-none focus-visible:ring-2 focus-visible:ring-primary"
          :class="
            expected === 'approved'
              ? STATUS_BOX.success
              : goesToRunoff
                ? 'border-warning/50 bg-warning/10'
                : STATUS_BOX.error
          "
        >
          <p class="text-highlighted font-semibold">
            {{ t("session.finalVote.confirmTitle") }}
          </p>
          <p class="text-default mt-1 text-sm whitespace-pre-line">
            {{ question.trim() }}
          </p>
          <div v-if="isElection" class="mt-2 space-y-1">
            <p class="text-highlighted text-sm font-medium">
              {{ electionText.outcome(electionRecord) }}
              <span class="text-muted font-normal">
                ·
                {{
                  assent
                    ? methodText
                    : t(`session.enums.voteMethod.${vote.method}`)
                }}
              </span>
            </p>
            <VoteElection v-if="!assent" :election="electionRecord" />
          </div>
          <p
            v-else
            class="text-default mt-1 flex flex-wrap items-center gap-2 text-sm"
          >
            <UBadge
              :color="expected === 'approved' ? 'success' : 'error'"
              variant="solid"
              :label="t(`session.vote.result.${expected}`)"
            />
            <span class="tabular-nums">{{ methodText }}</span>
          </p>
          <p
            v-if="!assent && !isElection"
            class="text-muted mt-1 text-xs tabular-nums"
          >
            {{ baseText }}
          </p>
          <p class="text-muted mt-2 text-xs">
            {{ t("session.itemVote.confirmDescription") }}
          </p>
        </div>
      </form>
    </template>
    <template #footer="{ close }">
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton
          color="neutral"
          variant="ghost"
          :label="confirming ? t('common.back') : t('common.cancel')"
          @click="cancelOrBack(close)"
        />
        <UButton
          v-if="confirming"
          type="button"
          icon="i-lucide-gavel"
          :color="expected === 'approved' || goesToRunoff ? 'primary' : 'error'"
          :label="t('session.finalVote.confirm')"
          :loading="recording || Boolean(session.busy.value['item-vote'])"
          :disabled="blocked || recording"
          @click="record"
        />
        <UButton
          v-else
          type="submit"
          form="session-item-vote-form"
          icon="i-lucide-gavel"
          :label="t('session.itemVote.submit')"
          :disabled="blocked"
        />
      </div>
    </template>
  </UModal>
</template>
