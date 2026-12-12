<script setup lang="ts">
import { amendmentVoteMajority } from "~~/shared/constants/domain";
import { defaultVoteMethod, voteMethodsFor } from "~~/shared/utils/votes";
import type { VoteInput } from "~~/shared/types/api";
import {
  isSessionVoteReady,
  sessionCleanVote,
  sessionEmptyVote,
  sessionVoteOutcome,
} from "~/composables/session/sessionModel";
import { useSessionConsoleContext } from "~/composables/session/useSessionConsole";
import type { LiveTallyAnnounce } from "~/composables/session/liveTally";
import { sessionVoteCounted } from "~/composables/session/dirtyDialog";
import { useDirtyDialog } from "~/composables/session/useDirtyDialog";

/**
 * One vote on a bloc of amendments (user's decision of 2026-11-21): the
 * amendments chosen in the bloc, or the bloc on screen, are voted together
 * with any counted method (by show of hands, registered delegation by
 * delegation, secret, counted live too, or the portal), under the
 * majority the document's amendments need. Carried, every one is approved;
 * not carried, every one is rejected. Approving them by assent stays in
 * «Aprobar en bloque por asentimiento».
 */
const session = useSessionConsoleContext();
const { t } = useI18n();

/** Every counted method; the voting portal only in an AGET. */
const methods = computed(() =>
  voteMethodsFor(session.assembly.value?.type, { assent: false }),
);

const open = computed({
  get: () => session.blocVoteDialog.open,
  set: (value: boolean) => {
    session.blocVoteDialog.open = value;
  },
});
const ids = computed(() => session.blocVoteDialog.ids);
const codes = computed(() => ids.value.map((id) => session.label(id)));

const proposedMajority = computed(() =>
  session.document.value
    ? amendmentVoteMajority(session.document.value.kind)
    : "simple",
);
/** A blank form on the assembly's usual method (ENM-12). */
const emptyVote = () =>
  sessionEmptyVote(
    proposedMajority.value,
    null,
    defaultVoteMethod(session.assembly.value?.type, methods.value),
  );
const vote = ref<VoteInput>(emptyVote());
watch(open, (isOpen) => {
  if (isOpen) vote.value = emptyVote();
});
const outcome = computed(() =>
  sessionVoteOutcome(
    vote.value,
    session.settings.value,
    session.voteHeadcount.value,
  ),
);
const blocked = computed(
  () => ids.value.length < 2 || !isSessionVoteReady(vote.value, outcome.value),
);
/**
 * What a secret vote counted here announces on the projection: the bloc's
 * amendments by id, which the projection names in its own language (it may
 * run in another one than this console).
 */
const announce = computed<LiveTallyAnnounce | null>(() => ({
  subject: { type: "decision", id: null },
  group: { kind: "bloc", amendmentIds: [...ids.value] },
}));
const saving = computed(() => Boolean(session.busy.value["bloc-vote"]));
// Counted votes or a roll call under way are not lost by a stray Escape or
// click outside; the X and «Cancelar» ask first (E-127).
const { onDismiss, onOpenUpdate } = useDirtyDialog({
  open,
  dirty: () => sessionVoteCounted(vote.value),
  question: () => ({
    title: t("session.discard.voteTitle"),
    description: t("session.discard.voteDescription"),
  }),
  confirm: session.confirm,
});

async function submit(): Promise<void> {
  if (blocked.value) return;
  if (await session.voteBloc(ids.value, sessionCleanVote(vote.value))) {
    open.value = false;
  }
}
</script>

<template>
  <UModal
    :open="open"
    :dismissible="false"
    :title="t('session.blocVote.title', { count: ids.length }, ids.length)"
    :description="t('session.blocVote.description')"
    :ui="{ content: 'sm:max-w-2xl' }"
    @update:open="onOpenUpdate"
    @close:prevent="onDismiss"
  >
    <template #body>
      <form
        id="session-bloc-vote-form"
        class="space-y-4"
        @submit.prevent="submit"
      >
        <p class="text-highlighted text-sm font-medium">
          {{ codes.join(", ") }}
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
          form="session-bloc-vote-form"
          icon="i-lucide-gavel"
          :label="t('session.blocVote.submit')"
          :loading="saving"
          :disabled="blocked"
        />
      </div>
    </template>
  </UModal>
</template>
