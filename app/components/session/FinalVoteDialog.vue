<script setup lang="ts">
import {
  defaultVoteMethod,
  voteMethodsFor,
  voteTextKey,
} from "~~/shared/utils/votes";
import type { VoteInput } from "~~/shared/types/api";
import type { ConsolidationConflict } from "~~/shared/types/content";
import type { Passage } from "~~/shared/utils/content/passages";
import {
  isSessionFinalVoteReady,
  sessionCleanVote,
  sessionEmptyVote,
  sessionFinalVoteBlockers,
  sessionFinalVoteResult,
  sessionVoteOutcome,
} from "~/composables/session/sessionModel";
import { useSessionConsole } from "~/composables/session/useSessionConsole";
import type { LiveTallyAnnounce } from "~/composables/session/liveTally";
import { useVoteBaseText } from "~/composables/session/useVoteBaseText";
import { sessionVoteCounted } from "~/composables/session/dirtyDialog";
import { useDirtyDialog } from "~/composables/session/useDirtyDialog";
import { STATUS_BOX } from "~/utils/statusTone";

/**
 * Final vote on the whole text. The document's majority is the default, and
 * texts nobody opposes (minutes, for instance) can be approved by assent,
 * without counts. Recording takes two steps: the Mesa checks the result
 * before confirming it. When approved, the server consolidates the approved
 * amendments. Those it cannot apply are listed as a warning and never
 * refuse the vote (user's decision of 2026-12-09): an approval stores the
 * text without them, pending a correction of form that incorporates them.
 * Amendments still open block the vote, listed by
 * who has to act: the Mesa (undecided), the assembly (late ones
 * it has not agreed to treat), the main authors (transactionals drafted in
 * the room they have not accepted) and the Secretaría (validated and not
 * published, undecided or approved; user's decision of 2026-12-09). Those
 * never validated do not block: they lapse when the vote is recorded, and
 * the dialog says so before, in the form and in the check. Passages where
 * approved amendments collide are worded first, or left pending
 * conciliation by an explicit choice (user's decisions of 2026-11-21,
 * `allowPendingPassages`): the text is then approved pending conciliation.
 */
const session = useSessionConsole();
const { t } = useI18n();

const open = computed({
  get: () => session.finalVoteDialog.open,
  set: (value: boolean) => {
    session.finalVoteDialog.open = value;
  },
});
const document = computed(() => session.document.value);

/** What a secret vote counted here announces on the projection. */
const announce = computed<LiveTallyAnnounce | null>(() =>
  document.value
    ? { subject: { type: "document", id: document.value.id } }
    : null,
);

/**
 * Every method, assent included (a text nobody opposes needs no count); the
 * voting portal only in an AGET (voteMethodsFor).
 */
const finalVoteMethods = computed(() =>
  voteMethodsFor(session.assembly.value?.type),
);

const vote = ref<VoteInput>(sessionEmptyVote("simple"));
const serverConflicts = ref<ConsolidationConflict[]>([]);
const serverUndecided = ref<string[]>([]);
const serverTie = ref(false);
/**
 * Vote leaving the passages still to word pending conciliation (user's
 * decisions of 2026-11-21): an explicit choice, never the default.
 */
const leavePending = ref(false);
/** Second step: the result is shown for a last check before recording. */
const confirming = ref(false);
const summary = useTemplateRef<HTMLElement>("summary");

watch(open, (isOpen) => {
  if (!isOpen) return;
  // "Present" opens empty: the latest headcount fills it (VoteDialog). The
  // method is the usual one: assent for minutes, the portal in an AGET.
  vote.value = sessionEmptyVote(
    document.value?.majority ?? "simple",
    null,
    defaultVoteMethod(session.assembly.value?.type, finalVoteMethods.value, {
      documentKind: document.value?.kind,
    }),
  );
  serverConflicts.value = [];
  serverUndecided.value = [];
  serverTie.value = false;
  leavePending.value = false;
  confirming.value = false;
});

// Any change to the vote sends the Mesa back to the first step, and so does
// a new headcount: with "present" empty it changes the base of the result.
watch(
  [vote, () => session.voteHeadcount.value?.id],
  () => {
    confirming.value = false;
  },
  { deep: true },
);

/** Every amendment still open, split by who has to act (server ids too). */
const blockers = computed(() =>
  sessionFinalVoteBlockers(session.amendments.value, serverUndecided.value),
);
/** Anything at all holds the vote back. */
const anyBlocker = computed(
  () =>
    blockers.value.undecided.length > 0 ||
    blockers.value.superseded.length > 0 ||
    blockers.value.late.length > 0 ||
    blockers.value.awaitingAuthors.length > 0 ||
    blockers.value.unpublished.length > 0,
);
/** Never validated: they lapse when the vote is recorded. */
const lapsing = computed(() => blockers.value.lapsing);
/**
 * What the Mesa cannot settle by deciding: transactionals that can no
 * longer go ahead (to withdraw), late amendments the assembly has not
 * agreed to treat, transactionals drafted in the room the main authors have
 * not accepted and amendments the Secretaría has not published.
 */
const otherBlockers = computed(() =>
  [
    {
      key: "session.preview.superseded",
      icon: "i-lucide-git-pull-request-closed",
      ids: blockers.value.superseded,
    },
    {
      key: "session.preview.late",
      icon: "i-lucide-clock-alert",
      ids: blockers.value.late,
    },
    {
      key: "session.preview.awaitingAuthors",
      icon: "i-lucide-user-round-check",
      ids: blockers.value.awaitingAuthors,
    },
    {
      key: "session.finalVote.unpublished",
      icon: "i-lucide-eye-off",
      ids: blockers.value.unpublished,
    },
  ].filter((group) => group.ids.length > 0),
);
const conflicts = computed(() =>
  serverConflicts.value.length > 0
    ? serverConflicts.value
    : session.preview.value.conflicts,
);
// An empty "present" counts on the latest headcount, as on the server.
const outcome = computed(() =>
  sessionVoteOutcome(
    vote.value,
    session.settings.value,
    session.voteHeadcount.value,
  ),
);
/**
 * The base the result is counted on, for the confirmation: "Base de
 * cálculo: 40 miembros presentes", with the count's day when it is not
 * today's.
 */
const baseText = useVoteBaseText(
  vote,
  () => session.settings.value,
  () => session.voteHeadcount.value,
);
const expected = computed(() =>
  sessionFinalVoteResult(vote.value, outcome.value),
);
const assent = computed(() => vote.value.method === "assent");
const pendingCount = computed(() => session.pendingPassages.value.length);
/**
 * Passages left pending conciliation, only when chosen: a rejection needs
 * nothing (the server refuses them only on an approval).
 */
const allowPending = computed(
  () => pendingCount.value > 0 && leavePending.value,
);
const blocked = computed(
  () =>
    !document.value ||
    // The amendments of this document have not loaded: an empty list would
    // hide undecided amendments.
    !session.amendmentsDto.value ||
    anyBlocker.value ||
    // Where approved amendments collide, the Mesa words the passage first,
    // or chooses to leave it pending conciliation.
    (pendingCount.value > 0 &&
      !allowPending.value &&
      expected.value === "approved") ||
    !isSessionFinalVoteReady(vote.value, outcome.value),
);

// Counted votes or a roll call under way are not lost by a stray Escape or
// click outside; the X and «Cancelar» ask first (M-117).
const { onDismiss, onOpenUpdate, discardAllowed } = useDirtyDialog({
  open,
  dirty: () => sessionVoteCounted(vote.value),
  question: () => ({
    title: t("session.discard.voteTitle"),
    description: t("session.discard.voteDescription"),
  }),
  confirm: session.confirm,
});

/** Leaves the vote for the passage to word, asking first over counted votes. */
async function wordPassage(passage: Passage): Promise<void> {
  if (!(await discardAllowed())) return;
  open.value = false;
  session.openWording(passage);
}

function conflictText(conflict: ConsolidationConflict): string {
  const code = session.label(conflict.amendmentId);
  return conflict.conflictsWith.length > 0
    ? t("session.preview.conflictWith", {
        code,
        others: conflict.conflictsWith.map(session.label).join(", "),
      })
    : t("session.preview.conflictInvalid", { code });
}

/**
 * Submitting the form (button or Enter in a count) only opens the check
 * step. Recording needs the separate confirm button, so pressing Enter twice
 * never records a vote.
 */
function review(): void {
  if (blocked.value) return;
  confirming.value = true;
  void nextTick(() => summary.value?.focus());
}

function cancelOrBack(close: () => void): void {
  if (confirming.value) confirming.value = false;
  else close();
}

async function record(): Promise<void> {
  if (blocked.value || !confirming.value) return;
  const result = await session.finalVote({
    vote: sessionCleanVote(vote.value),
    ...(allowPending.value ? { allowPendingPassages: true } : {}),
  });
  if (result.ok) {
    open.value = false;
    return;
  }
  confirming.value = false;
  serverConflicts.value = result.conflicts;
  serverUndecided.value = result.undecided;
  serverTie.value = result.tie;
}
</script>

<template>
  <UModal
    :open="open"
    :dismissible="false"
    :title="t('session.finalVote.title')"
    :description="document?.title"
    :ui="{ content: 'sm:max-w-2xl' }"
    @update:open="onOpenUpdate"
    @close:prevent="onDismiss"
  >
    <template #body>
      <form
        v-if="document"
        id="session-final-vote-form"
        class="space-y-4"
        @submit.prevent="review"
      >
        <UAlert
          v-if="blockers.undecided.length > 0"
          color="warning"
          variant="subtle"
          icon="i-lucide-list-todo"
          :title="
            t(
              'session.finalVote.undecided',
              { count: blockers.undecided.length },
              blockers.undecided.length,
            )
          "
          :description="blockers.undecided.map(session.label).join(', ')"
        />
        <UAlert
          v-for="group in otherBlockers"
          :key="group.key"
          color="warning"
          variant="subtle"
          :icon="group.icon"
          :title="t(group.key, { count: group.ids.length }, group.ids.length)"
          :description="group.ids.map(session.label).join(', ')"
        />
        <UAlert
          v-if="lapsing.length > 0"
          color="neutral"
          variant="subtle"
          icon="i-lucide-hourglass"
          :title="
            t(
              'session.finalVote.lapsing',
              { count: lapsing.length },
              lapsing.length,
            )
          "
          :description="lapsing.map(session.label).join(', ')"
        />
        <UAlert
          v-if="session.pendingPassages.value.length > 0"
          color="warning"
          variant="subtle"
          icon="i-lucide-pen-line"
          :title="
            t(
              'session.preview.pendingWordings',
              { count: session.pendingPassages.value.length },
              session.pendingPassages.value.length,
            )
          "
        >
          <template #description>
            <ul class="mt-1 space-y-1">
              <li
                v-for="passage in session.pendingPassages.value"
                :key="passage.key"
                class="flex flex-wrap items-center gap-2"
              >
                <span>{{
                  passage.amendmentIds.map(session.label).join(", ")
                }}</span>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="outline"
                  icon="i-lucide-pen-line"
                  :label="t('session.wording.set')"
                  @click="wordPassage(passage)"
                />
              </li>
            </ul>
            <UCheckbox
              v-model="leavePending"
              class="mt-3"
              :label="
                t(
                  'session.finalVote.leavePending',
                  { count: pendingCount },
                  pendingCount,
                )
              "
              :description="t('session.finalVote.leavePendingHint')"
            />
          </template>
        </UAlert>
        <UAlert
          v-if="conflicts.length > 0"
          color="warning"
          variant="subtle"
          icon="i-lucide-git-compare"
          :title="t('session.finalVote.conflictsTitle')"
        >
          <template #description>
            <ul class="mt-1 list-disc space-y-1 ps-4">
              <li v-for="conflict in conflicts" :key="conflict.amendmentId">
                {{ conflictText(conflict) }}
              </li>
            </ul>
            <p class="mt-2">{{ t("session.finalVote.conflictsHint") }}</p>
          </template>
        </UAlert>
        <UAlert
          v-if="serverTie"
          color="warning"
          variant="subtle"
          icon="i-lucide-scale"
          :title="t('session.vote.tieTitle')"
          :description="t('session.vote.tieRepeat')"
        />

        <SessionVoteFields
          v-model="vote"
          :settings="session.settings.value"
          :headcount="session.voteHeadcount.value"
          :methods="finalVoteMethods"
          :announce="announce"
          :focus-counts="session.pendingPassages.value.length === 0"
          unanimity
        />

        <div
          v-if="confirming"
          ref="summary"
          tabindex="-1"
          role="status"
          class="rounded-lg border p-3 outline-none focus-visible:ring-2 focus-visible:ring-primary"
          :class="
            expected === 'approved' ? STATUS_BOX.success : STATUS_BOX.error
          "
        >
          <p class="text-highlighted font-semibold">
            {{ t("session.finalVote.confirmTitle") }}
          </p>
          <p
            class="text-default mt-1 flex flex-wrap items-center gap-2 text-sm"
          >
            <UBadge
              :color="expected === 'approved' ? 'success' : 'error'"
              variant="solid"
              :label="t(`session.vote.result.${expected}`)"
            />
            <span class="tabular-nums">
              {{
                assent
                  ? vote.unanimous
                    ? t("session.itemVote.unanimous")
                    : t("session.enums.approvalMethod.assent")
                  : `${t(`session.enums.voteMethod.${vote.method}`)} · ${t(
                      voteTextKey(
                        vote.method,
                        "session.card.voteCounts",
                        "session.card.voteCountsSecret",
                      ),
                      {
                        inFavor: vote.inFavor ?? 0,
                        against: vote.against ?? 0,
                        abstentions: vote.abstentions ?? 0,
                        blank: vote.blank ?? 0,
                      },
                    )}`
              }}
            </span>
          </p>
          <p v-if="!assent" class="text-muted mt-1 text-xs tabular-nums">
            {{ baseText }}
          </p>
          <p
            v-if="expected === 'approved' && allowPending"
            class="text-warning mt-1 text-xs"
          >
            {{
              t(
                "session.finalVote.pendingNote",
                { count: pendingCount },
                pendingCount,
              )
            }}
          </p>
          <p
            v-if="expected === 'approved' && conflicts.length > 0"
            class="text-warning mt-1 text-xs"
          >
            {{
              t(
                "session.finalVote.unappliedNote",
                { count: conflicts.length },
                conflicts.length,
              )
            }}
          </p>
          <p v-if="lapsing.length > 0" class="text-muted mt-1 text-xs">
            {{
              t(
                "session.finalVote.lapsingNote",
                {
                  count: lapsing.length,
                  codes: lapsing.map(session.label).join(", "),
                },
                lapsing.length,
              )
            }}
          </p>
          <p class="text-muted mt-2 text-xs">
            {{ t("session.finalVote.confirmDescription") }}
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
          :color="expected === 'approved' ? 'primary' : 'error'"
          :label="t('session.finalVote.confirm')"
          :loading="Boolean(session.busy.value['final-vote'])"
          :disabled="blocked"
          @click="record"
        />
        <UButton
          v-else
          type="submit"
          form="session-final-vote-form"
          icon="i-lucide-gavel"
          :label="t('session.finalVote.submit')"
          :disabled="blocked"
        />
      </div>
    </template>
  </UModal>
</template>
