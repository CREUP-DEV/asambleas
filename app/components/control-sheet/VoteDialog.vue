<script setup lang="ts">
import type {
  DocumentKind,
  Majority,
  VoteMethod,
} from "~~/shared/constants/domain";
import { defaultVoteMethod, voteMethodsFor } from "~~/shared/utils/votes";
import type { VoteInput } from "~~/shared/types/api";
import {
  isSessionFinalVoteReady,
  sessionEmptyVote,
  sessionVoteOutcome,
} from "~/composables/session/sessionModel";
import { focusOnClose as giveFocusOnClose } from "~/composables/accessibility/menuDialogFocus";
import type { ItemVoteContext } from "~/composables/control-sheet/-model";

/**
 * A vote recorded from the control sheet (an amendment's, a document's
 * final vote): the console's own fields (SessionVoteFields: the members
 * present from the latest headcount, those not cast worked out, the
 * result previewed; a final vote by assent may be unanimous), so what is stored is what the console would store. Nothing
 * is projected from here.
 */
const props = defineProps<{
  title: string;
  description?: string;
  /** The majority it starts with (the document's, or an amendment's). */
  majority: Majority;
  context: ItemVoteContext;
  busy: boolean;
  /**
   * Assent as a method (a document's final vote); an amendment's vote
   * leaves it out, since approving by assent is its own action.
   */
  withAssent?: boolean;
  /** The kind of the document a final vote is on: minutes start on assent. */
  documentKind?: DocumentKind | null;
  /**
   * Where the focus goes as the dialog closes, when the button that opened
   * it is gone (a recorded vote replaces it); null leaves it to the
   * dialog, which goes back to that button.
   */
  focusOnClose?: () => HTMLElement | null;
  /**
   * Leaves out the line saying that nothing is projected from here, where
   * the panel already says it under its buttons (an amendment's
   * «Resultado», M-130): one notice per fact.
   */
  hideNotProjected?: boolean;
}>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ submit: [vote: VoteInput] }>();

const { t } = useI18n();

const content = {
  onCloseAutoFocus: (event: Event) => {
    giveFocusOnClose(event, props.focusOnClose?.());
  },
};

/** Show of hands, registered and secret (and assent); the portal in AGETs. */
const methods = computed<VoteMethod[]>(() =>
  voteMethodsFor(props.context.type, { assent: props.withAssent }),
);

/**
 * A blank form on the usual method (ENM-12): assent for the final vote of
 * minutes, the portal in an AGET, else a show of hands.
 */
const emptyVote = () =>
  sessionEmptyVote(
    props.majority,
    null,
    defaultVoteMethod(props.context.type, methods.value, {
      documentKind: props.documentKind,
    }),
  );
const vote = ref<VoteInput>(emptyVote());
watch(open, (value) => {
  if (value) vote.value = emptyVote();
});
const outcome = computed(() =>
  sessionVoteOutcome(
    vote.value,
    props.context.settings,
    props.context.headcount,
  ),
);
const ready = computed(() =>
  isSessionFinalVoteReady(vote.value, outcome.value),
);
</script>

<template>
  <UModal
    v-model:open="open"
    :title="title"
    :description="description"
    :content="content"
    :ui="{ content: 'sm:max-w-xl' }"
  >
    <template #body>
      <div class="space-y-3">
        <SessionVoteFields
          v-model="vote"
          :settings="context.settings"
          :methods="methods"
          :headcount="context.headcount"
          :unanimity="withAssent"
        />
        <!-- What the caller adds to the form (the final vote's choice to
             leave passages pending conciliation, and the amendments it
             lapses). -->
        <slot />
        <p v-if="!hideNotProjected" class="text-muted text-xs">
          {{ t("controlSheet.results.notProjected") }}
        </p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton
          color="neutral"
          variant="outline"
          :label="t('common.cancel')"
          @click="open = false"
        />
        <UButton
          icon="i-lucide-gavel"
          :label="t('session.vote.submit')"
          :loading="busy"
          :disabled="!ready || busy"
          @click="emit('submit', vote)"
        />
      </div>
    </template>
  </UModal>
</template>
