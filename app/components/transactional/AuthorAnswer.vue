<script setup lang="ts">
import type { AmendmentStatus } from "~~/shared/constants/domain";
import type { AcceptanceBody, AmendmentDto } from "~~/shared/types/api";
import {
  transactionalAnswerNotNeeded,
  transactionalAnswerOf,
  transactionalAuthorTurn,
  transactionalClosure,
  transactionalRejectedByAuthors,
  type TransactionalClosureSource,
} from "~/composables/amendment/transactional";
import { amendmentMainAuthor } from "~/composables/amendment/workspace";
import type { Block } from "~~/shared/types/content";
import {
  transactionalAcceptConfirm,
  transactionalAcceptanceCompletes,
  transactionalSourceCodes,
  type TransactionalAnswer,
} from "./-acceptance";

/**
 * A transactional proposed over the amendment being read, from that
 * amendment's side: which one it is, where it stands, and what the
 * amendment's main author answered (who, what, when), so its co-authors see
 * it too, also once the transactional was decided. While it waits for the
 * main author, the card leads to reading it first: «Leer y responder» opens
 * the transactional, whose detail shows what it changes and takes the answer
 * (user's decision of 2026-12-11, UXM-9); only one card on the screen gets
 * it as the primary button (`primary`). The main author may still answer
 * right here ("Aceptar" / "Rechazar", secondary, POST
 * .../{transactional}/acceptance). Neither answer can be changed afterwards
 * without the Mesa, and this card does not show the transactional's text, so
 * both ask first (transactional/-acceptance.ts): a rejection closes it for
 * everyone; an acceptance shows what the transactional changes (only the
 * passage it touches, in a box that scrolls, when the document's text is
 * given) and says that it cannot be changed afterwards, or, when it is the
 * last answer a validated one waits for, what it replaces («Aceptar y
 * sustituir»). Its code above opens the transactional whole too. The Mesa
 * records answers given in the room from the transactional's own detail.
 * When it closed before the main author answered (an amendment it groups
 * was settled, another transactional replaced one, or it was withdrawn), it
 * says the answer is no longer needed and why, so nobody keeps waiting for
 * it.
 */
const props = withDefaults(
  defineProps<{
    transactional: AmendmentDto;
    /** The amendment it would replace (the one being read). */
    source: AmendmentDto;
    /** Base URL of the document's amendments: .../amendments. */
    amendmentsUrl: string;
    actorMemberId: string | null;
    labelOf: (id: string) => string;
    statusOf?: (id: string) => AmendmentStatus | undefined;
    /**
     * The amendments of the document the viewer sees, whole (status and
     * when it was settled), to tell which one closed it. Without it, the
     * closure is not explained.
     */
    amendmentOf?: (id: string) => TransactionalClosureSource | undefined;
    /**
     * «Leer y responder» is the screen's primary action (the first card to
     * answer); «Aceptar» never is.
     */
    primary?: boolean;
    /**
     * The document's text, to show what the transactional changes before
     * accepting it; without it, the confirmation shows no text.
     */
    base?: Block[] | null;
  }>(),
  {
    statusOf: undefined,
    amendmentOf: undefined,
    primary: false,
    base: null,
  },
);

const emit = defineEmits<{
  /** The transactional, as the acceptance left it. */
  updated: [amendment: AmendmentDto];
  conflict: [];
  select: [id: string];
}>();

const { t, locale } = useI18n();
const api = useApi();
const toast = useToast();
const confirmId = useId();

const busy = ref<AcceptanceBody["decision"] | null>(null);
/** The answer being confirmed, if any. */
const confirming = ref<TransactionalAnswer | null>(null);
const acceptButton = useTemplateRef<{ $el?: HTMLElement }>("acceptButton");
const rejectButton = useTemplateRef<{ $el?: HTMLElement }>("rejectButton");
const confirmButton = useTemplateRef<{ $el?: HTMLElement }>("confirmButton");

watch(
  () => props.transactional.id,
  () => {
    confirming.value = null;
  },
);

const mainAuthor = computed(() => amendmentMainAuthor(props.source));
/** The main author's row among the transactional's parties. */
const party = computed(() =>
  transactionalAnswerOf(
    props.transactional.acceptances,
    mainAuthor.value?.id ?? null,
  ),
);
const label = computed(() => props.labelOf(props.transactional.id));
/** The viewer's member is the main author, and it is its turn. */
const canAnswer = computed(() =>
  transactionalAuthorTurn(
    props.transactional,
    props.source,
    props.actorMemberId,
  ),
);
/**
 * What the main author answered, for everyone else. Once another main
 * author's rejection closed it, an answer never given is not news: the
 * progress line already says it is closed.
 */
const showState = computed(
  () =>
    party.value !== null &&
    (party.value.decision !== "pending" ||
      props.transactional.status === "submitted"),
);
/**
 * Closed before the main author answered: why the answer is no longer
 * needed ("Ya no hace falta responder: ..."), naming the amendment settled
 * or replaced at the moment it closed when the viewer sees it, or just that
 * it closed (withdrawn, or no lookup to tell).
 */
const notNeeded = computed(() => {
  if (
    !transactionalAnswerNotNeeded(
      props.transactional,
      mainAuthor.value?.id ?? null,
    )
  ) {
    return null;
  }
  const closure = transactionalClosure(props.transactional, props.amendmentOf);
  if (!closure?.sourceId) return t("transactional.answer.notNeeded.closed");
  return t(`transactional.answer.notNeeded.${closure.reason}`, {
    source: props.labelOf(closure.sourceId),
  });
});
/**
 * Decided otherwise (voted, lapsed...): the progress line says nothing
 * then, so its outcome is shown.
 */
const showOutcome = computed(
  () =>
    props.transactional.status !== "submitted" &&
    !transactionalRejectedByAuthors(props.transactional),
);

// Answered elsewhere meanwhile (another device, the Mesa): nothing to confirm.
watch(canAnswer, (can) => {
  if (!can) confirming.value = null;
});

/**
 * What accepting it says first: what it replaces when it is the last answer
 * a validated one waits for, else that the answer cannot be changed.
 */
const acceptConfirm = computed(() => {
  const memberId = mainAuthor.value?.id ?? null;
  const completes =
    memberId !== null &&
    transactionalAcceptanceCompletes(props.transactional, memberId);
  const { text, confirm } = transactionalAcceptConfirm(
    true,
    completes,
    label.value,
    transactionalSourceCodes(props.transactional.sourceIds, props.labelOf),
  );
  return {
    text: t(text.key, text.params ?? {}),
    confirm: t(confirm.key, confirm.params ?? {}),
  };
});

async function ask(decision: TransactionalAnswer): Promise<void> {
  confirming.value = decision;
  await nextTick();
  confirmButton.value?.$el?.focus();
}

async function cancelConfirm(): Promise<void> {
  const asked = confirming.value;
  confirming.value = null;
  await nextTick();
  (asked === "accepted" ? acceptButton : rejectButton).value?.$el?.focus();
}

async function answer(decision: AcceptanceBody["decision"]): Promise<void> {
  busy.value = decision;
  try {
    const body: AcceptanceBody = { decision };
    const updated = await api.send<AmendmentDto>(
      `${props.amendmentsUrl}/${props.transactional.id}/acceptance`,
      { body },
    );
    confirming.value = null;
    toast.add({
      title: t("amendment.acceptances.recorded"),
      description:
        decision === "rejected"
          ? t("amendment.acceptances.rejectedDescription")
          : undefined,
      color: "success",
      icon: "i-lucide-check",
    });
    emit("updated", updated);
  } catch (error) {
    api.notifyError(error, "amendment.acceptances.failed");
    if (api.isConflict(error)) {
      confirming.value = null;
      emit("conflict");
    }
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <div class="border-default flex flex-col gap-2 rounded-md border p-3">
    <div class="flex flex-wrap items-center gap-2">
      <UButton
        size="xs"
        color="secondary"
        variant="soft"
        icon="i-lucide-git-merge"
        :label="label"
        :aria-label="t('transactional.answer.open', { label })"
        @click="emit('select', transactional.id)"
      />
      <CommonStatusBadge
        v-if="showOutcome"
        kind="amendment"
        :value="transactional.status"
      />
      <TransactionalProgress
        :amendment="transactional"
        :label-of="labelOf"
        :status-of="statusOf"
      />
    </div>

    <template v-if="party && mainAuthor">
      <!-- The main author's turn: answer here. -->
      <template v-if="canAnswer">
        <p class="text-highlighted text-sm font-medium">
          {{ t("transactional.answer.question", { label }) }}
        </p>
        <!-- Neither answer can be changed afterwards: confirm first.
             Accepting shows what it changes, read before answering. -->
        <div
          v-if="confirming"
          class="flex flex-col gap-2"
          role="group"
          :aria-labelledby="confirmId"
        >
          <div
            v-if="confirming === 'accepted' && base"
            class="border-default max-h-64 overflow-y-auto rounded-md border p-2 text-sm"
          >
            <ContentAmendmentDiff
              :id="transactional.id"
              :base="base"
              :ops="transactional.ops"
              :context="0"
            />
          </div>
          <p :id="confirmId" class="text-default text-sm">
            {{
              confirming === "accepted"
                ? acceptConfirm.text
                : t("transactional.answer.rejectConfirm")
            }}
          </p>
          <div class="flex flex-wrap gap-2">
            <UButton
              ref="confirmButton"
              :icon="
                confirming === 'accepted' ? 'i-lucide-check' : 'i-lucide-x'
              "
              :color="confirming === 'accepted' ? 'primary' : 'error'"
              size="sm"
              :loading="busy === confirming"
              :disabled="busy !== null"
              :label="
                confirming === 'accepted'
                  ? acceptConfirm.confirm
                  : t('amendment.acceptances.reject')
              "
              @click="confirming && answer(confirming)"
            />
            <UButton
              color="neutral"
              variant="ghost"
              size="sm"
              :disabled="busy !== null"
              :label="t('amendment.actions.cancel')"
              @click="cancelConfirm"
            />
          </div>
        </div>
        <template v-else>
          <p class="text-muted text-sm">
            {{ t("transactional.answer.hint") }}
          </p>
          <div class="flex flex-wrap gap-2">
            <!-- Read it first: its detail shows what it changes and answers. -->
            <UButton
              icon="i-lucide-book-open"
              size="sm"
              :color="primary ? 'primary' : 'neutral'"
              :variant="primary ? 'solid' : 'outline'"
              :disabled="busy !== null"
              :label="t('transactional.answer.read')"
              :aria-label="t('transactional.answer.readLabel', { label })"
              @click="emit('select', transactional.id)"
            />
            <UButton
              ref="acceptButton"
              icon="i-lucide-check"
              color="neutral"
              variant="outline"
              size="sm"
              :disabled="busy !== null"
              :label="t('amendment.acceptances.accept')"
              @click="ask('accepted')"
            />
            <UButton
              ref="rejectButton"
              icon="i-lucide-x"
              color="neutral"
              variant="outline"
              size="sm"
              :disabled="busy !== null"
              :label="t('amendment.acceptances.reject')"
              @click="ask('rejected')"
            />
          </div>
        </template>
      </template>
      <p
        v-else-if="notNeeded"
        class="text-muted flex items-start gap-1.5 text-sm"
      >
        <!-- Closed on its own before anyone answered for this amendment. -->
        <UIcon
          name="i-lucide-info"
          class="mt-0.5 size-4 shrink-0"
          aria-hidden="true"
        />
        {{ notNeeded }}
      </p>
      <template v-else-if="showState">
        <!-- Everyone else (co-authors included): who answered, what, when. -->
        <p class="text-default text-sm">
          {{
            t(`transactional.answer.state.${party.decision}`, {
              member: party.member.acronym,
            })
          }}
          <span v-if="party.decidedAt" class="text-dimmed text-xs">
            · {{ formatDateTime(party.decidedAt, { locale }) }}
          </span>
        </p>
      </template>
    </template>
  </div>
</template>
