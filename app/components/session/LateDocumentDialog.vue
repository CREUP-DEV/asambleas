<script setup lang="ts">
import { NOTE_MAX_LENGTH } from "~~/shared/constants/amendment";
import type { VoteInput } from "~~/shared/types/api";
import { defaultVoteMethod, voteMethodsFor } from "~~/shared/utils/votes";
import {
  DECISION_METHODS,
  LATE_DOCUMENT_DECISIONS,
  type DecisionMethod,
  type LateDocumentDecision,
} from "~~/shared/constants/domain";
import {
  isSessionVoteReady,
  sessionCleanVote,
  sessionEmptyVote,
  sessionVoteOutcome,
} from "~/composables/session/sessionModel";
import { useSessionConsole } from "~/composables/session/useSessionConsole";
import type { LiveTallyAnnounce } from "~/composables/session/liveTally";
import { sessionVoteCounted } from "~/composables/session/dirtyDialog";
import { useDirtyDialog } from "~/composables/session/useDirtyDialog";

/**
 * A secret vote counted here announces a decision of the Mesa, which has
 * no row before it is recorded (as AdmissionDialog's).
 */
const LATE_DOCUMENT_ANNOUNCE: LiveTallyAnnounce = {
  subject: { type: "decision", id: null },
};

/**
 * Whether the assembly treats a document that came in late («Tratarlo» or
 * «No tratarlo», owner's decision of 2026-12-16), as AdmissionDialog does
 * for late amendments: who decided (the Mesa, the Secretaría, assent or a
 * vote with its counts, never a default: UXS-3) and an optional note, kept
 * in the decision's record. A vote that does not pass decides the opposite.
 */
const session = useSessionConsole();
const { t } = useI18n();

const voteMethods = computed(() =>
  voteMethodsFor(session.assembly.value?.type, { assent: false }),
);

const open = computed({
  get: () => session.lateDocumentDialog.open,
  set: (value: boolean) => {
    session.lateDocumentDialog.open = value;
  },
});

const title = computed(() => {
  const id = session.lateDocumentDialog.documentId;
  return (
    session.agenda.value?.documents.find((document) => document.id === id)
      ?.title ?? ""
  );
});

const decision = ref<LateDocumentDecision>("treated");
const method = ref<DecisionMethod | undefined>(undefined);
const note = ref("");
const emptyVote = () =>
  sessionEmptyVote(
    "simple",
    null,
    defaultVoteMethod(session.assembly.value?.type, voteMethods.value),
  );
const vote = ref<VoteInput>(emptyVote());
const { onDismiss, onOpenUpdate } = useDirtyDialog({
  open,
  dirty: () => method.value === "vote" && sessionVoteCounted(vote.value),
  question: () => ({
    title: t("session.discard.voteTitle"),
    description: t("session.discard.voteDescription"),
  }),
  confirm: session.confirm,
});

watch(open, (isOpen) => {
  if (!isOpen) return;
  decision.value = session.lateDocumentDialog.decision;
  method.value = undefined;
  note.value = "";
  vote.value = emptyVote();
});

const decisionItems = computed(() =>
  LATE_DOCUMENT_DECISIONS.map((value) => ({
    label: t(`session.lateDocument.${value}`),
    value,
  })),
);
const methodItems = computed(() =>
  DECISION_METHODS.map((value) => ({
    label: t(`session.enums.decisionMethod.${value}`),
    value,
  })),
);

const outcome = computed(() =>
  sessionVoteOutcome(
    vote.value,
    session.settings.value,
    session.voteHeadcount.value,
  ),
);

const blocked = computed(
  () =>
    !session.lateDocumentDialog.documentId ||
    !method.value ||
    (method.value === "vote" && !isSessionVoteReady(vote.value, outcome.value)),
);

async function submit(): Promise<void> {
  const chosenMethod = method.value;
  const id = session.lateDocumentDialog.documentId;
  if (blocked.value || !chosenMethod || !id) return;
  const ok = await session.decideLateDocument(id, {
    decision: decision.value,
    method: chosenMethod,
    note: note.value.trim() || null,
    vote: chosenMethod === "vote" ? sessionCleanVote(vote.value) : null,
  });
  if (ok) open.value = false;
}
</script>

<template>
  <UModal
    :open="open"
    :dismissible="false"
    :content="session.menuDialogContent"
    :title="t('session.lateDocument.dialog.title')"
    :description="t('session.lateDocument.dialog.description', { title })"
    :ui="{ content: 'sm:max-w-xl' }"
    @update:open="onOpenUpdate"
    @close:prevent="onDismiss"
  >
    <template #body>
      <form
        id="session-late-document-form"
        class="space-y-5"
        @submit.prevent="submit"
      >
        <URadioGroup
          v-model="decision"
          :legend="t('session.lateDocument.dialog.decision')"
          :items="decisionItems"
          orientation="horizontal"
        />
        <URadioGroup
          v-model="method"
          :legend="t('session.admission.method')"
          :items="methodItems"
          orientation="horizontal"
          :ui="{ fieldset: 'flex-wrap gap-x-4 gap-y-2' }"
        />
        <!-- Why the main button waits: the Mesa chooses the method (UXS-3). -->
        <p v-if="!method" class="text-muted text-xs" role="status">
          {{ t("session.admission.methodRequired") }}
        </p>
        <p v-if="method === 'vote'" class="text-muted text-xs">
          {{
            decision === "treated"
              ? t("session.lateDocument.dialog.voteTreated")
              : t("session.lateDocument.dialog.voteNotTreated")
          }}
        </p>

        <SessionVoteFields
          v-if="method === 'vote'"
          v-model="vote"
          :methods="voteMethods"
          :settings="session.settings.value"
          :headcount="session.voteHeadcount.value"
          :show-note="false"
          :announce="LATE_DOCUMENT_ANNOUNCE"
        />

        <UFormField
          :label="t('session.admission.note')"
          :help="t('session.lateDocument.dialog.noteHelp')"
          name="late-document-note"
        >
          <UTextarea
            v-model="note"
            :rows="2"
            autoresize
            :maxlength="NOTE_MAX_LENGTH"
            class="w-full"
          />
        </UFormField>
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
          form="session-late-document-form"
          :color="decision === 'treated' ? 'primary' : 'error'"
          :icon="
            decision === 'treated' ? 'i-lucide-check' : 'i-lucide-octagon-x'
          "
          :label="t('session.lateDocument.dialog.save')"
          :loading="Boolean(session.busy.value['late-document'])"
          :disabled="blocked"
        />
      </div>
    </template>
  </UModal>
</template>
