<script setup lang="ts">
import type { AmendmentStatus } from "~~/shared/constants/domain";
import type { AmendmentDto } from "~~/shared/types/api";
import { ownAnswerKey } from "./-answer";
import {
  transactionalProgressMessage,
  transactionalProgressOf,
} from "~/composables/amendment/transactional";
import {
  amendmentAuthorsInOrder,
  amendmentLateState,
  amendmentStatusLine,
  isAmendmentPrivate,
} from "~/composables/amendment/workspace";

/**
 * One amendment in the workspace list, kept to what tells them apart:
 * label (its code already names the main author, so no member badge
 * repeats it; how many more present it), "De forma" when it is not the
 * usual content kind, one status only when it says
 * something (where it stands with the Secretaría while it is a draft or
 * waits for it, the outcome once decided: amendmentStatusLine; a presented,
 * public amendment, the usual case, shows none) and one line of
 * justification.
 * A presented transactional says instead, in one line, what it waits for
 * (the main authors still to answer, or who rejected it) or which
 * amendments it replaced; while its parties or the Secretaría have it, its
 * status «Presentada» shows too.
 *
 * Before the label, whether the account has read it (ReadMark).
 *
 * Only what asks the viewer to act stays besides that: the Secretaría's
 * note when it asked for a correction, that a late amendment waits for the
 * assembly's decision, and that it came in late; in «Mías» (`mine`), a
 * main presenter's rejection or transactional, and where a draft acts
 * (`where`). Kind, change typology,
 * admission, the main presenter's answer, relations and transactional links
 * are in the detail. The content kind and the transactional one (its code
 * is "T n") show no kind.
 *
 * An amendment that is not public yet has a dashed border and says who can
 * see it. The whole card is one button that selects the amendment
 * (`data-amendment-card` lets the page give it focus back).
 */
const props = withDefaults(
  defineProps<{
    amendment: AmendmentDto;
    /** "12 · CEUM 4", or the draft label. */
    label: string;
    labelOf: (id: string) => string;
    selected?: boolean;
    /**
     * Status of another amendment of the document (the workspace list), so
     * a transactional can tell whether it replaced the ones it combines.
     */
    statusOf?: (id: string) => AmendmentStatus | undefined;
    /**
     * In «Mías»: the main presenter's answer that changes the author's next
     * step (it rejects it, or proposes a transactional) shows as one line,
     * without opening «Ver detalles» (UXM-5).
     */
    mine?: boolean;
    /**
     * Where a draft acts («Artículo 3 · Párrafo 2»), as the detail says it,
     * so drafts tell each other apart (UXM-11). Shown only on a draft.
     */
    where?: string | null;
  }>(),
  {
    selected: false,
    statusOf: undefined,
    mine: false,
    where: null,
  },
);

const emit = defineEmits<{ select: [id: string] }>();

const { t } = useI18n();
const { member } = useMe();

/**
 * A presented, undecided transactional out of the Secretaría's hands: its
 * progress line is its status (the same rule as the review panel), also
 * once a main author rejected it ("Rechazada por CEUM").
 */
const progress = computed(() =>
  transactionalProgressOf(
    props.amendment,
    member.value?.id ?? null,
    props.statusOf,
  ),
);
const hasProgress = computed(
  () =>
    progress.value !== null &&
    transactionalProgressMessage(progress.value, "long") !== null,
);
/** Main author first; the rest are counted. */
const authors = computed(() => amendmentAuthorsInOrder(props.amendment));
const lateState = computed(() => amendmentLateState(props.amendment));
const isPrivate = computed(() => isAmendmentPrivate(props.amendment));
/** One status: the review badge while it says more, else the status. */
const statusLine = computed(() => amendmentStatusLine(props.amendment));
const showStatus = computed(
  () =>
    (!hasProgress.value &&
      statusLine.value.type === "status" &&
      props.amendment.status !== "submitted") ||
    presentedTransactional.value,
);
/**
 * A transactional still with its parties or the Secretaría says
 * «Presentada» beside its label, so whoever presented it and its parties
 * see it is there (user's decision of 2026-11-21); the progress line below
 * says what it waits for.
 */
const presentedTransactional = computed(
  () =>
    props.amendment.kind === "transactional" &&
    props.amendment.status === "submitted" &&
    progress.value !== null &&
    (progress.value.stage === "authors" ||
      progress.value.stage === "validation" ||
      progress.value.stage === "publication"),
);
/** "De forma": what the code does not say. */
const kindLabel = computed(() =>
  props.amendment.kind === "formal" ? t("amendment.kinds.formal") : null,
);
const correctionNote = computed(() =>
  props.amendment.reviewState === "correction_requested"
    ? props.amendment.correctionNote
    : null,
);
/**
 * The main presenter's answer to one of the reader's own amendments, while
 * it is undecided and the answer is readable (`position` is null when it
 * is hidden): only a rejection or a transactional, which ask the author
 * what to do next. Never names who presents the document (UXM-5).
 */
const answerKey = computed(() => ownAnswerKey(props.amendment, props.mine));
/** Where a draft acts (UXM-11). */
const draftWhere = computed(() =>
  props.amendment.status === "draft" ? props.where : null,
);

/**
 * Whether the account has read it: a dot while it is left to read (never
 * on one already decided, which nobody has to read any more), "Con
 * cambios", or a tick.
 */
const marks = useReadMarks();
const readMark = computed(() => {
  const mark = marks.amendment(props.amendment.id);
  return mark && (mark.open || mark.state === "read") ? mark : null;
});
</script>

<template>
  <button
    type="button"
    class="group w-full rounded-lg border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ui-primary)"
    :class="[
      selected
        ? 'border-primary bg-primary/5 ring-primary ring-1'
        : isPrivate
          ? 'border-accented bg-elevated/30 hover:bg-elevated/60'
          : 'border-default bg-default hover:bg-elevated/60',
      isPrivate ? 'border-dashed' : '',
    ]"
    :aria-current="selected ? 'true' : undefined"
    :data-amendment-card="amendment.id"
    @click="emit('select', amendment.id)"
  >
    <span class="flex flex-wrap items-center gap-1.5">
      <ReadMark
        kind="amendment"
        :state="readMark?.state"
        :own="readMark?.own"
      />
      <span class="text-highlighted font-semibold tabular-nums">
        {{ label }}
      </span>
      <UBadge
        v-if="kindLabel"
        color="neutral"
        variant="outline"
        size="md"
        :label="kindLabel"
      />
      <span v-if="authors.others.length > 0" class="text-muted text-xs">
        {{
          t(
            "amendment.card.moreAuthors",
            { count: authors.others.length },
            authors.others.length,
          )
        }}
      </span>
      <span v-if="showStatus" class="ms-auto flex items-center">
        <CommonStatusBadge kind="amendment" :value="amendment.status" />
      </span>
    </span>

    <TransactionalProgress
      v-if="hasProgress"
      :amendment="amendment"
      :label-of="labelOf"
      :status-of="statusOf"
      class="mt-2"
    />
    <AmendmentReviewBadge
      :amendment="amendment"
      :show-badge="!hasProgress"
      class="mt-2"
    />

    <!-- Where a draft acts: drafts are all «Borrador» otherwise. -->
    <span v-if="draftWhere" class="text-muted mt-2 block truncate text-sm">
      {{ draftWhere }}
    </span>

    <!-- The main presenter's answer that asks the author to act. -->
    <span v-if="answerKey" class="mt-2 flex items-start gap-1.5 text-sm">
      <UIcon
        name="i-lucide-reply"
        class="text-muted mt-0.5 size-4 shrink-0"
        aria-hidden="true"
      />
      <span class="text-default">{{ t(answerKey) }}</span>
    </span>

    <!-- Late: waiting for the assembly's decision, or just out of time. -->
    <span v-if="lateState" class="mt-2 flex items-start gap-1.5 text-sm">
      <UIcon
        name="i-lucide-clock-alert"
        class="text-warning mt-0.5 size-4 shrink-0"
        aria-hidden="true"
      />
      <span class="text-default">
        <span class="font-medium">
          {{
            lateState === "late" && amendment.admission === "admitted"
              ? t("amendment.lateAdmitted")
              : t("amendment.late")
          }}
        </span>
        <template v-if="lateState === 'awaiting_decision'">
          · {{ t("amendment.lateState.awaiting") }}
        </template>
      </span>
    </span>

    <!-- What the Secretaría asked to fix; the detail has the action. -->
    <span v-if="correctionNote" class="mt-2 flex items-start gap-1.5 text-sm">
      <UIcon
        name="i-lucide-message-square-warning"
        class="text-warning mt-0.5 size-4 shrink-0"
        aria-hidden="true"
      />
      <span class="text-default line-clamp-2">
        <span class="font-medium">
          {{ t("amendment.review.noteFromSecretaria") }}:
        </span>
        {{ correctionNote }}
      </span>
    </span>

    <!-- Seen, not read: the button's name stops at its state; the detail
         reads it whole under «Por qué» (ACC-ENM-7). -->
    <span
      v-if="amendment.justification"
      class="text-muted mt-2 line-clamp-1 text-sm"
      aria-hidden="true"
    >
      {{ amendment.justification }}
    </span>
  </button>
</template>
