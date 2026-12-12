<script setup lang="ts">
import { amendmentVoteMajority } from "~~/shared/constants/domain";
import { defaultVoteMethod, voteMethodsFor } from "~~/shared/utils/votes";
import type { VoteInput } from "~~/shared/types/api";
import {
  isSessionDecidable,
  isSessionVoteReady,
  sessionCleanVote,
  sessionEmptyVote,
  sessionVoteOutcome,
} from "~/composables/session/sessionModel";
import { useSessionConsoleContext } from "~/composables/session/useSessionConsole";
import type { LiveTallyAnnounce } from "~/composables/session/liveTally";
import { sessionVoteCounted } from "~/composables/session/dirtyDialog";
import { useDirtyDialog } from "~/composables/session/useDirtyDialog";
import { useSessionStageLabel } from "~/composables/session/useSessionStageLabel";
import { statusLabelKey } from "~/utils/statusColors";

/**
 * Records the vote on one amendment. It proposes the majority of the
 * document's kind (amendmentVoteMajority: absolute in a reform of the
 * Estatutos or a regulation, simple otherwise); the Mesa may pick another.
 */
const session = useSessionConsoleContext();
const { t } = useI18n();

/** Every counted method; the voting portal only in an AGET. */
const methods = computed(() =>
  voteMethodsFor(session.assembly.value?.type, { assent: false }),
);

const open = computed({
  get: () => session.voteDialog.open,
  set: (value: boolean) => {
    session.voteDialog.open = value;
  },
});
const amendment = computed(() =>
  session.voteDialog.amendmentId
    ? (session.byId.value.get(session.voteDialog.amendmentId) ?? null)
    : null,
);

const proposedMajority = computed(() =>
  session.document.value
    ? amendmentVoteMajority(session.document.value.kind)
    : "simple",
);
/**
 * Says the majority the form proposes: absolute in a reform (RRI art.
 * 65.5), simple otherwise; never «simple» over an absolute proposal.
 */
const description = computed(() =>
  proposedMajority.value === "absolute"
    ? t("session.vote.descriptionReform")
    : t("session.vote.description"),
);
/** A blank form on the assembly's usual method (ENM-12). */
const emptyVote = () =>
  sessionEmptyVote(
    proposedMajority.value,
    null,
    defaultVoteMethod(session.assembly.value?.type, methods.value),
  );
const vote = ref<VoteInput>(emptyVote());
/** This form is recording the vote: the amendment it decides is its own. */
const recording = ref(false);
/**
 * The amendment whose vote this form recorded, for where the focus goes as
 * it closes (ACC-4).
 */
let recordedId: string | null = null;
const closeFocus = {
  onCloseAutoFocus: (event: Event) => {
    const id = recordedId;
    recordedId = null;
    if (id) session.focusAfterVote(event, id);
  },
};
// "Present" opens empty: the latest headcount fills it, on screen and on
// the server, also one another Mesa device takes while the form is open.
watch(open, (isOpen) => {
  if (isOpen) {
    vote.value = emptyVote();
    recording.value = false;
    recordedId = null;
  }
});
/**
 * Decided meanwhile from elsewhere (another console, the control sheet):
 * the form goes, which ends its count on the projection
 * (SessionVoteFields), and only the amendment's status is left. A draft is
 * not decided: one sent back to its authors for a correction is not
 * votable now (notVotable), and may come back.
 */
const decided = computed(
  () =>
    !recording.value &&
    amendment.value !== null &&
    amendment.value.status !== "submitted" &&
    amendment.value.status !== "draft",
);
/** Its code and status, as the queue names them. */
const decidedLine = computed(() =>
  amendment.value
    ? `${session.label(amendment.value.id)} · ${t(statusLabelKey("amendment", amendment.value.status))}`
    : "",
);
/**
 * Still undecided, but no longer votable now (SES-15): it went back to the
 * Secretaría or to the assembly's admission, lost its publication, or a
 * transactional waits for its authors or its sources' admission, as the
 * server checks it (isSessionDecidable). The form and its count stay, in
 * case it comes back; «Registrar» waits, and one line says why.
 */
const notVotable = computed(
  () =>
    !recording.value &&
    !decided.value &&
    amendment.value !== null &&
    !isSessionDecidable(amendment.value, session.byId.value),
);
const stageText = useSessionStageLabel();
/** Why it cannot be voted now, as the queue words its stage. */
const notVotableLine = computed(() => {
  const current = amendment.value;
  if (!current || !notVotable.value) return "";
  const stage = session.stageOf(current);
  // Validated and admitted but private reads «Por decidir» in the queue.
  const why =
    stage === "open" && current.publishedAt === null
      ? t("session.card.publishFirst")
      : stageText(stage, current);
  return `${session.label(current.id)} · ${why}`;
});

// An empty "present" counts on the latest headcount, as on the server.
const outcome = computed(() =>
  sessionVoteOutcome(
    vote.value,
    session.settings.value,
    session.voteHeadcount.value,
  ),
);
/** A pending transactional over it, which the vote would withdraw. */
const transactionalsLine = computed(() =>
  amendment.value ? session.transactionalsOver.line(amendment.value) : null,
);
const blocked = computed(() => !isSessionVoteReady(vote.value, outcome.value));
/** What a secret vote counted here announces on the projection. */
const announce = computed<LiveTallyAnnounce | null>(() =>
  amendment.value
    ? { subject: { type: "amendment", id: amendment.value.id } }
    : null,
);
const saving = computed(() =>
  amendment.value ? Boolean(session.busy.value[amendment.value.id]) : false,
);
// Counted votes or a roll call under way are not lost by a stray Escape or
// click outside; the X and «Cancelar» ask first (M-117). Once decided from
// elsewhere the count has already gone, so the form closes without asking.
const { onDismiss, onOpenUpdate } = useDirtyDialog({
  open,
  dirty: () => !decided.value && sessionVoteCounted(vote.value),
  question: () => ({
    title: t("session.discard.voteTitle"),
    description: t("session.discard.voteDescription"),
  }),
  confirm: session.confirm,
});

async function submit(): Promise<void> {
  if (!amendment.value || blocked.value || decided.value || notVotable.value) {
    return;
  }
  const id = amendment.value.id;
  recording.value = true;
  let recorded = false;
  try {
    recorded = Boolean(
      await session.vote(amendment.value, sessionCleanVote(vote.value)),
    );
  } finally {
    if (recorded) {
      recordedId = id;
      open.value = false;
    } else {
      recording.value = false;
    }
  }
}
</script>

<template>
  <UModal
    :open="open"
    :dismissible="false"
    :title="
      t('session.vote.title', {
        code: amendment ? session.label(amendment.id) : '',
      })
    "
    :description="description"
    :ui="{ content: 'sm:max-w-2xl' }"
    :content="closeFocus"
    @update:open="onOpenUpdate"
    @close:prevent="onDismiss"
  >
    <template #body>
      <UAlert
        v-if="amendment && decided"
        color="neutral"
        variant="subtle"
        icon="i-lucide-gavel"
        role="status"
        :title="decidedLine"
      />
      <form
        v-else-if="amendment"
        id="session-vote-form"
        class="space-y-4"
        @submit.prevent="submit"
      >
        <UAlert
          v-if="notVotable"
          color="warning"
          variant="subtle"
          icon="i-lucide-pause"
          role="status"
          :title="notVotableLine"
        />
        <p
          v-if="transactionalsLine"
          class="text-default flex items-start gap-1.5 text-sm"
        >
          <UIcon
            name="i-lucide-git-merge"
            class="text-warning mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          {{ transactionalsLine }}
        </p>
        <SessionVoteFields
          v-model="vote"
          :methods="methods"
          :settings="session.settings.value"
          :headcount="session.voteHeadcount.value"
          :announce="announce"
          focus-counts
        />
      </form>
    </template>
    <template #footer="{ close }">
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton
          color="neutral"
          variant="ghost"
          :label="t('common.cancel')"
          @click="close"
        />
        <UButton
          type="submit"
          form="session-vote-form"
          icon="i-lucide-gavel"
          :label="t('session.vote.submit')"
          :loading="saving"
          :disabled="blocked || !amendment || decided || notVotable"
        />
      </div>
    </template>
  </UModal>
</template>
