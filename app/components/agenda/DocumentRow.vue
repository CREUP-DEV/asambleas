<script setup lang="ts">
import type { DocumentSummaryDto } from "~~/shared/types/api";
import { unreadAmendmentsPath } from "~/composables/document/documentLinks";
import { isPendingProgress } from "~/composables/document/documentProgress";

/**
 * One document under an agenda item: title and reference linking to the
 * document, kind, who presents it ("CEUM con UPV", at most two co-presenters
 * before "N más"), amendment count in words ("4 enmiendas") and the
 * countdown of its amendment window.
 *
 * Once published its status badge is only for its presenters
 * (useDocumentStatusShown); everyone gets whether the account
 * has read it (ReadMark), how many of its amendments are left to read,
 * which opens the document with only those listed, and the result of its
 * final vote (DocumentFinalVoteBadge: «Aprobado», «Rechazado» or «Aprobado ·
 * pendiente de conciliar», DOC-4).
 *
 * Before publication it also says, in a sentence, where the document stands
 * and what comes next (useDocumentProgress). With `editTo` (the presenter's
 * own draft) it offers the next step: prepare it, keep working on it or fix
 * it and send it again.
 *
 * The `actions` slot puts the page's own buttons at the end of the row,
 * above the link that covers it (the documents page: «Editar la ficha»).
 * The strip of badges lets a click through to that link, in its gaps and on
 * a plain badge, so the whole card opens the document; only links, buttons
 * and what explains itself on hover (who presents it, the read mark's
 * tooltip) keep the pointer, as does the window countdown, whose exact date
 * is its title.
 *
 * `compact` (the agenda page) keeps only what is needed to find a document
 * and see how it stands: format icon, title, status, the amendment count in
 * words and that call to action (AgendaDocumentBadges). Presenters, the
 * window countdown and the progress sentence are left out.
 */
const props = withDefaults(
  defineProps<{
    document: DocumentSummaryDto;
    to: string;
    /** The editor of the user's own draft, for the call to action. */
    editTo?: string | null;
    compact?: boolean;
  }>(),
  { editTo: null, compact: false },
);

const { t } = useI18n();

const progress = useDocumentProgress(() => props.document);
const pending = computed(() => isPendingProgress(progress.value.state));
const callToAction = computed(() =>
  props.editTo && progress.value.actionLabel
    ? progress.value.actionLabel
    : null,
);

// Its amendment window, against the shared clock.
const { countdown: windowCountdown } = useDocumentWindow(() => props.document);

const showStatus = useDocumentStatusShown(() => props.document);
const marks = useReadMarks();
const mark = computed(() => marks.document(props.document.id));
/** Amendments to it the account still has to read. */
const amendmentsLeft = computed(
  () => marks.index.value.amendmentsLeft.get(props.document.id) ?? 0,
);

const amendmentsLabel = computed(() =>
  t(
    "agenda.document.amendments",
    { count: props.document.amendmentCount },
    props.document.amendmentCount,
  ),
);

const SENTENCE_COLORS: Record<string, string> = {
  neutral: "text-muted",
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  error: "text-error",
};
</script>

<template>
  <!-- Compact, the badges stay beside the title while it keeps 14rem, so the
       read mark alone never takes a line of its own (M-027). -->
  <div
    class="border-default hover:bg-elevated/50 focus-within:bg-elevated/50 group relative flex rounded-md border px-3 py-2 sm:items-center sm:justify-between"
    :class="
      compact
        ? 'flex-row flex-wrap items-start gap-x-3 gap-y-2'
        : 'flex-col gap-2 sm:flex-row'
    "
  >
    <div class="min-w-0 space-y-1" :class="{ 'flex-[1_1_14rem]': compact }">
      <NuxtLink
        :to="props.to"
        class="text-highlighted focus-visible:outline-primary block min-w-0 font-medium after:absolute after:inset-0 after:rounded-md hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <UIcon
          :name="
            document.format === 'file'
              ? 'i-lucide-file-text'
              : 'i-lucide-file-pen-line'
          "
          class="text-muted me-1 inline-block size-4 align-middle"
          aria-hidden="true"
        />
        <span>{{ document.title }}</span>
        <span
          v-if="document.reference"
          class="text-muted text-sm font-normal tabular-nums"
        >
          · {{ document.reference }}</span
        >
      </NuxtLink>
      <div
        v-if="!compact"
        class="text-muted flex flex-wrap items-center gap-1.5 text-xs"
      >
        <span>{{ t(`agenda.documentKinds.${document.kind}`) }}</span>
        <template v-if="document.format === 'file'">
          <span aria-hidden="true">·</span>
          <span>{{ t("agenda.formats.file") }}</span>
        </template>
        <template v-if="windowCountdown">
          <span aria-hidden="true">·</span>
          <!-- Above the link, so its exact date (title) shows on hover. -->
          <CommonCountdown
            class="relative z-[1]"
            :to="windowCountdown.at"
            :label="windowCountdown.label"
            icon="i-lucide-timer"
            :urgent-hours="48"
          />
        </template>
      </div>
      <!-- Where it stands and what comes next (before publication) -->
      <p
        v-if="pending && !compact"
        class="flex items-start gap-1.5 text-sm"
        :class="SENTENCE_COLORS[progress.color]"
        data-testid="document-progress"
      >
        <UIcon
          :name="progress.icon"
          class="mt-0.5 size-4 shrink-0"
          aria-hidden="true"
        />
        <span class="line-clamp-3 break-words">{{ progress.sentence }}</span>
      </p>
    </div>

    <AgendaDocumentBadges
      v-if="compact"
      :document="document"
      :edit-to="editTo"
      :to="props.to"
      class="pointer-events-none relative z-[1] min-h-6 sm:justify-end [&>:is(a,button,[title])]:pointer-events-auto"
    />
    <div
      v-else
      class="pointer-events-none relative z-[1] flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end [&>:is(a,button,[title])]:pointer-events-auto"
    >
      <DocumentPresenters
        :document="document"
        :max-others="2"
        class="pointer-events-auto"
      />
      <UBadge
        v-if="pending"
        :color="progress.color"
        variant="subtle"
        size="md"
        :label="progress.label"
      />
      <CommonStatusBadge
        v-else-if="showStatus"
        kind="document"
        :value="document.status"
      />
      <ReadMark
        v-if="!pending"
        kind="document"
        :state="mark?.state"
        :own="mark?.own"
      />
      <DocumentFinalVoteBadge :document="document" />
      <UBadge
        v-if="!pending && (document.amendable || document.amendmentCount > 0)"
        color="neutral"
        variant="soft"
        size="md"
        icon="i-lucide-message-square-diff"
        class="tabular-nums"
        :label="amendmentsLabel"
        data-testid="document-amendment-count"
      />
      <NuxtLink
        v-if="amendmentsLeft > 0"
        :to="unreadAmendmentsPath(props.to)"
        class="focus-visible:outline-primary inline-flex rounded-md hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2"
        data-testid="document-amendments-left"
      >
        <UBadge
          color="primary"
          variant="subtle"
          size="md"
          class="tabular-nums"
          :label="
            t(
              'readMarks.amendmentsHere',
              { count: amendmentsLeft },
              amendmentsLeft,
            )
          "
        />
      </NuxtLink>
      <UButton
        v-if="callToAction && editTo"
        :to="editTo"
        size="xs"
        :color="progress.state === 'correction' ? 'warning' : 'primary'"
        trailing-icon="i-lucide-arrow-right"
        :label="callToAction"
        :aria-label="`${callToAction}: ${document.title}`"
      />
      <slot name="actions" />
    </div>
  </div>
</template>
