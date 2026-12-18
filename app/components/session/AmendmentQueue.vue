<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import type { AmendmentDto } from "~~/shared/types/api";
import {
  sessionValidationBreakdown,
  sessionValidationIds,
} from "~/composables/session/sessionModel";
import { useSessionConsole } from "~/composables/session/useSessionConsole";
import { assemblyPath } from "~/composables/assembly/-sections";
import { sameBloc } from "~~/shared/utils/liveBloc";
import { scrollParentOf } from "~/utils/scrollAnchor";

/**
 * The amendments of the document on screen, in text order, as a compact
 * list: one line each (code, who, one status) that opens into its details
 * and actions. What is debated now leads the console (NowPanel); this list
 * is where the Mesa looks ahead. Its title names the document, and when it
 * is not the one the room is debating (picked in the agenda) it says so:
 * debating from here moves the room to it, after asking.
 *
 * Late amendments come first, as "Fuera de plazo": the assembly decides
 * whether to treat them (AdmissionDialog) and only then can they be debated
 * and decided. Amendments that change the same passage are grouped with a
 * one-click transactional. In a document that incorporates accepted
 * amendments, a line says so: those the main presenter accepts are
 * already in the text. Those the Secretaría has not validated yet (or a
 * member's transactional the main authors have not accepted yet) sit
 * apart, folded away, since the Mesa cannot debate them: whoever can
 * validate them does it there (asking first when it is several at once) or
 * opens them in Validación, where they can also be sent back.
 *
 * «Seleccionar para bloque» (user's decision of 2026-11-19) puts a checkbox
 * on every row the Mesa may approve in a bloc, accepted or not, with quick
 * fills («Las aceptadas», «Ninguna») and a bar stuck to the bottom that
 * names the selection, puts it on screen or takes it off (only the console
 * in control) and approves it by assent (BulkAssentDialog, the same dialog
 * the accepted shortcut opens prefilled).
 *
 * When this console puts a document in debate, the column scrolls to its
 * start once it has loaded, so «Ahora en debate» folds into the bar on top
 * and the document fills the column (session.documentScrolls). Only on a
 * wide screen: the phone's single column has no such bar, and the jump
 * would leave the card with the next step thousands of pixels behind
 * (M-120).
 *
 * On a phone the bloc's bar keeps the count and the approval by assent in
 * view and puts the other actions in «Más» (M-121), so it does not cover a
 * third of the screen; the range hint shows only with a mouse.
 */
const session = useSessionConsole();
const { t } = useI18n();
const localePath = useLocalePath();

const document = computed(() => session.document.value);
/** A document without amendments shows its text here instead. */
const takesAmendments = computed(
  () =>
    !document.value ||
    (document.value.amendable && document.value.format !== "file"),
);
/** The heading names the document the list (or the text) belongs to. */
const title = computed(() => {
  const current = document.value;
  const name = current?.reference ?? current?.title ?? null;
  if (!name) return t("session.queue.title");
  return takesAmendments.value
    ? t("session.queue.titleFor", { document: name })
    : t("session.queue.documentText", { title: name });
});
/** A Mesa member picked another document than the one the room debates. */
const notLive = computed(
  () => Boolean(document.value) && !session.showingLiveDocument.value,
);
const queue = computed(() => session.queue.value);
const visible = (amendment: AmendmentDto) => session.isVisible(amendment);

const pending = computed(() => queue.value.pending);
const pendingIds = computed(() =>
  pending.value.map((amendment) => amendment.id),
);
const awaitingValidation = computed(() => queue.value.validation);
const validationOpen = ref(false);
const validatable = computed(() =>
  sessionValidationIds(awaitingValidation.value),
);
/** A closed assembly takes no admission but from an Admin. */
const writable = useAssemblyWritable();
const validating = computed(() => Boolean(session.busy.value.validate));
/** Who the folded group waits for, as one short line under its title. */
const validationDetail = computed(() => {
  const { toValidate, inCorrection, awaitingAuthors } =
    sessionValidationBreakdown(awaitingValidation.value);
  return [
    awaitingAuthors > 0
      ? t(
          "session.queue.validationAwaitingAuthors",
          { count: awaitingAuthors },
          awaitingAuthors,
        )
      : null,
    toValidate > 0
      ? t(
          "session.queue.validationToValidate",
          { count: toValidate },
          toValidate,
        )
      : null,
    inCorrection > 0
      ? t(
          "session.queue.validationInCorrection",
          { count: inCorrection },
          inCorrection,
        )
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
});
const validationPath = computed(() =>
  session.assembly.value
    ? localePath(assemblyPath(session.assembly.value.slug, "validation"))
    : null,
);

/** Validating several at once publishes them all: ask first. */
async function validateAll(): Promise<void> {
  const ids = validatable.value;
  const count = ids.length;
  if (count === 0) return;
  const confirmed = await session.confirm({
    title: t("session.validateConfirm.title", { count }, count),
    description: t("session.validateConfirm.description", { count }, count),
    items: ids.map(session.label),
    confirmLabel: t("session.actions.validate"),
    confirmIcon: "i-lucide-badge-check",
  });
  if (confirmed) await session.validateAmendments(ids);
}
const entries = computed(() =>
  queue.value.entries
    .map((entry) =>
      entry.type === "amendment"
        ? visible(entry.amendment)
          ? entry
          : null
        : {
            ...entry,
            amendments: entry.amendments.filter(visible),
          },
    )
    .filter(
      (entry) =>
        entry !== null &&
        (entry.type === "amendment" || entry.amendments.length > 0),
    )
    .map((entry) => entry!),
);

const counts = computed(() => session.queueCounts.value);

/** «12 enmiendas · 3 por decidir · 1 aprobada»: each number with its own plural. */
const countsLabel = computed(() => {
  const piece = (
    key: "total" | "undecided" | "approved" | "unanswered",
    count: number,
  ) => t(`session.queue.amendmentCount.${key}`, { count }, count);
  return [
    piece("total", counts.value.presented),
    piece("undecided", counts.value.undecided),
    piece("approved", counts.value.approved),
    // Still without the main presenter's answer, only while some are
    // (UXS-20): the answers are given in the room as the debate opens.
    ...(counts.value.unanswered > 0
      ? [piece("unanswered", counts.value.unanswered)]
      : []),
  ].join(" · ");
});

const hideDecided = computed({
  get: () => session.hideDecided.value,
  set: (value: boolean) => {
    session.hideDecided.value = value;
  },
});

/**
 * Admitted amendments the main presenter accepts, ready to be approved
 * together by assent (a way of voting when nobody opposes). In a document
 * that incorporates accepted amendments there are none: accepting already
 * approved them.
 */
const readyForAssent = computed(() => session.assentPlan.value.ready.length);

// Bloc ---------------------------------------------------------------------------

const blocMode = computed({
  get: () => session.blocMode.value,
  set: (value: boolean) => {
    if (value) session.blocMode.value = true;
    else session.cancelBloc();
  },
});
/** Rows the Mesa may put in a bloc: the switch shows only with some. */
const blocAvailable = computed(() => session.blocOrder.value.length > 0);
const blocSelected = computed(() => session.blocSelected.value);
const blocCodes = computed(() =>
  blocSelected.value.map((id) => session.label(id)).join(", "),
);
/**
 * The selection is what is on screen (but for those approved since): the
 * bar offers to take it off rather than to project it again.
 */
const blocProjected = computed(() => {
  const onScreen = session.blocOnScreen.value;
  if (onScreen.length === 0) return false;
  const selectable = new Set(session.blocOrder.value);
  return sameBloc(
    blocSelected.value,
    onScreen.filter((id) => selectable.has(id)),
  );
});
const liveBusy = computed(() => Boolean(session.busy.value.live));
const blocClosed = computed(() => !session.inSession.value);
/** The same actions as the bar's buttons, for «Más» on a phone. */
const blocMoreItems = computed<DropdownMenuItem[][]>(() => {
  const selected = blocSelected.value;
  const actions: DropdownMenuItem[] = [];
  if (session.inControl.value) {
    actions.push(
      blocProjected.value
        ? {
            label: t("session.bloc.unproject"),
            icon: "i-lucide-monitor-off",
            disabled: liveBusy.value,
            onSelect: () => void session.unprojectBloc(),
          }
        : {
            label: t("session.bloc.project"),
            icon: "i-lucide-monitor-up",
            disabled:
              liveBusy.value || selected.length === 0 || blocClosed.value,
            onSelect: () => void session.projectBloc(selected),
          },
    );
  }
  actions.push(
    {
      label: t("session.blocVote.open"),
      icon: "i-lucide-gavel",
      disabled: selected.length < 2 || blocClosed.value,
      onSelect: () => session.openBlocVote(selected),
    },
    {
      label: t("session.alternatives.open"),
      icon: "i-lucide-scale",
      disabled:
        (selected.length < 2 && !session.roomAlternatives.value) ||
        blocClosed.value,
      onSelect: () => session.openAlternatives(selected),
    },
  );
  return [
    actions,
    [
      {
        label: t("common.cancel"),
        icon: "i-lucide-x",
        onSelect: () => session.cancelBloc(),
      },
    ],
  ];
});

const loading = computed(
  () =>
    !session.amendmentsDto.value &&
    (session.amendmentsStatus.value === "pending" ||
      session.documentStatus.value === "pending"),
);
const failed = computed(
  () => Boolean(session.amendmentsError.value) && !session.amendmentsDto.value,
);

const root = ref<HTMLElement | null>(null);
/** The jump to the document's start is for the wide console only. */
const isDesktop = useMediaQuery("(min-width: 1024px)");
let scrollPending = false;
/**
 * Until when the start is kept at the top: the document lays out after it
 * loads (a PDF page by page), and a scroll made while the column is still
 * short stops before the start. A scroll of the Mesa's own lets it go.
 */
let holdUntil = 0;
function placeStart(): void {
  if (Date.now() > holdUntil) return;
  root.value?.scrollIntoView({ block: "start" });
}
function scrollToStart(): void {
  if (!isDesktop.value) {
    scrollPending = false;
    return;
  }
  if (!scrollPending || loading.value) return;
  if (document.value?.id !== session.documentId.value) return;
  scrollPending = false;
  holdUntil = Date.now() + 2500;
  void nextTick(() => requestAnimationFrame(placeStart));
}
watch(
  () => session.documentScrolls.value,
  () => {
    scrollPending = true;
    scrollToStart();
  },
);
watch(
  () => [document.value?.id, loading.value],
  () => scrollToStart(),
);
useResizeObserver(root, () => placeStart());
// The column that scrolls (the page's, null, does not take the hold).
const scroller = computed(() =>
  root.value ? scrollParentOf(root.value) : null,
);
function letGo(): void {
  holdUntil = 0;
}
useEventListener(scroller, "wheel", letGo, { passive: true });
useEventListener(scroller, "touchstart", letGo, { passive: true });
useEventListener(scroller, "keydown", letGo);
useEventListener(scroller, "pointerdown", letGo);
</script>

<template>
  <!-- scroll-mt: the start shows below the folded bar on top. -->
  <section
    ref="root"
    class="scroll-mt-14 space-y-3"
    aria-labelledby="session-queue-title"
  >
    <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <!-- Over a document without amendments the text speaks for itself:
           its name stays for screen readers only. -->
      <h2
        id="session-queue-title"
        class="text-highlighted min-w-0 text-base font-semibold"
        :class="{ 'sr-only': !takesAmendments }"
      >
        {{ title }}
      </h2>
      <!-- Every presented one, as the agenda counts them; those not
           validated yet are listed apart below. -->
      <p
        v-if="document && session.amendmentsDto.value && counts.presented > 0"
        class="text-muted text-sm"
        aria-live="polite"
      >
        {{ countsLabel }}
      </p>
    </div>

    <p
      v-if="notLive"
      class="text-muted flex items-start gap-1.5 text-sm"
      role="note"
    >
      <UIcon
        name="i-lucide-eye"
        class="mt-0.5 size-4 shrink-0"
        aria-hidden="true"
      />
      {{ t("session.queue.notLive") }}
    </p>

    <p
      v-if="
        document && document.amendable && session.incorporatesAccepted.value
      "
      class="text-muted flex items-start gap-1.5 text-sm"
      role="note"
    >
      <UIcon
        name="i-lucide-file-check-2"
        class="mt-0.5 size-4 shrink-0"
        aria-hidden="true"
      />
      {{ t("session.queue.incorporateRule") }}
    </p>

    <div v-if="loading" class="space-y-2" role="status">
      <span class="sr-only">{{ t("session.queue.loading") }}</span>
      <USkeleton
        v-for="n in 5"
        :key="n"
        aria-hidden="true"
        class="h-11 w-full"
      />
    </div>

    <CommonEmptyState
      v-else-if="!session.documentId.value"
      icon="i-lucide-file-search"
      size="sm"
      :title="t('session.queue.noDocument')"
      :description="t('session.queue.noDocumentHint')"
    />

    <UAlert
      v-else-if="failed"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      :title="t('session.queue.error')"
      :actions="[
        {
          label: t('session.actions.retry'),
          color: 'neutral',
          variant: 'outline',
          onClick: () => {
            void session.refreshAmendments();
          },
        },
      ]"
    />

    <template v-else-if="document">
      <!-- No amendments to take: the Mesa reads the text itself, under a
           heading that names it (no note that it takes none). -->
      <SessionDocumentPreview v-if="!takesAmendments" :document="document" />
      <CommonEmptyState
        v-else-if="counts.total === 0 && awaitingValidation.length === 0"
        icon="i-lucide-inbox"
        size="sm"
        :title="t('session.queue.empty')"
        :description="t('session.queue.emptyHint')"
      />

      <div
        v-if="counts.total > 0"
        class="flex flex-wrap items-center gap-x-4 gap-y-2"
      >
        <USwitch
          v-model="hideDecided"
          size="sm"
          :label="t('session.queue.hideDecided')"
        />
        <USwitch
          v-if="blocAvailable || blocMode"
          v-model="blocMode"
          size="sm"
          :label="t('session.bloc.select')"
        />
        <UTooltip
          v-if="readyForAssent > 0"
          :text="t('session.queue.assentHint')"
        >
          <UButton
            size="xs"
            color="success"
            variant="outline"
            icon="i-lucide-check-check"
            :label="
              t(
                'session.queue.assentAccepted',
                { count: readyForAssent },
                readyForAssent,
              )
            "
            @click="session.openAssent()"
          />
        </UTooltip>
      </div>

      <!-- Quick fills of the bloc; shift-click ticks a range. -->
      <div
        v-if="blocMode"
        class="text-muted flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"
      >
        <span>{{ t("session.bloc.fill") }}</span>
        <UButton
          size="xs"
          color="neutral"
          variant="soft"
          :label="t('session.bloc.fillAccepted')"
          :disabled="readyForAssent === 0"
          @click="session.selectAcceptedBloc()"
        />
        <UButton
          size="xs"
          color="neutral"
          variant="soft"
          :label="t('session.bloc.fillNone')"
          :disabled="blocSelected.length === 0"
          @click="session.clearBlocSelection()"
        />
        <!-- Shift-click needs a keyboard and a mouse. -->
        <span class="text-dimmed pointer-fine:inline hidden text-xs">{{
          t("session.bloc.rangeHint")
        }}</span>
      </div>

      <!-- Late: the assembly decides whether to treat them first. -->
      <section
        v-if="pending.length > 0"
        class="border-warning/50 bg-warning/5 space-y-2 rounded-xl border p-3"
        aria-labelledby="session-queue-late"
      >
        <div class="flex flex-wrap items-center gap-2">
          <UIcon
            name="i-lucide-clock-alert"
            class="text-warning size-5 shrink-0"
            aria-hidden="true"
          />
          <h3 id="session-queue-late" class="text-highlighted font-semibold">
            {{
              t(
                "session.queue.lateTitle",
                { count: pending.length },
                pending.length,
              )
            }}
          </h3>
          <UButton
            v-if="writable"
            class="ms-auto"
            size="xs"
            color="warning"
            variant="soft"
            icon="i-lucide-gavel"
            :label="
              t(
                'session.queue.lateDecide',
                { count: pending.length },
                pending.length,
              )
            "
            :disabled="Boolean(session.busy.value.admission)"
            @click="session.openAdmission(pendingIds, 'admitted')"
          />
        </div>
        <p class="text-muted text-sm">{{ t("session.queue.lateHint") }}</p>
        <ul class="space-y-1.5">
          <li v-for="amendment in pending" :key="amendment.id">
            <SessionQueueRow :amendment="amendment" />
          </li>
        </ul>
      </section>

      <ol
        class="space-y-1.5"
        :aria-label="t('session.queue.listLabelByAnswer')"
      >
        <li
          v-for="entry in entries"
          :key="entry.type === 'cluster' ? `c-${entry.id}` : entry.amendment.id"
        >
          <SessionQueueRow
            v-if="entry.type === 'amendment'"
            :amendment="entry.amendment"
          />
          <section
            v-else
            class="border-error/30 space-y-1.5 rounded-xl border border-dashed p-2"
            :aria-label="
              t(
                'session.queue.clusterLabel',
                { count: entry.amendments.length },
                entry.amendments.length,
              )
            "
          >
            <div class="flex flex-wrap items-center gap-2 px-1">
              <UIcon
                name="i-lucide-git-compare"
                class="text-error size-4 shrink-0"
                aria-hidden="true"
              />
              <p class="text-highlighted min-w-0 flex-1 text-sm font-medium">
                {{
                  t("session.queue.clusterTitle", {
                    codes: entry.amendments
                      .map((a) => session.label(a.id))
                      .join(", "),
                  })
                }}
              </p>
              <UTooltip
                v-if="entry.openIds.length >= 2"
                :text="t('session.queue.clusterHint')"
              >
                <UButton
                  size="xs"
                  color="secondary"
                  variant="soft"
                  icon="i-lucide-git-merge"
                  :label="
                    t(
                      'session.queue.transactCluster',
                      { count: entry.openIds.length },
                      entry.openIds.length,
                    )
                  "
                  @click="session.openComposer(entry.openIds)"
                />
              </UTooltip>
            </div>
            <ul class="space-y-1.5">
              <li v-for="amendment in entry.amendments" :key="amendment.id">
                <SessionQueueRow :amendment="amendment" />
              </li>
            </ul>
          </section>
        </li>
      </ol>

      <!-- The bloc being selected, stuck to the bottom of the column (on a
           phone, of the page, above the «En sesión» pill). On a phone, the
           count and «Asentimiento»; the rest in «Más». -->
      <div
        v-if="blocMode"
        class="border-primary/40 bg-default sticky bottom-0 z-10 flex max-lg:bottom-[var(--shell-session-pill-room,0px)] flex-wrap items-center gap-2 rounded-xl border-2 p-2 shadow-md sm:p-3"
        role="region"
        :aria-label="t('session.bloc.barLabel')"
      >
        <p
          class="text-highlighted min-w-0 flex-1 basis-48 text-sm font-medium"
          aria-live="polite"
        >
          <template v-if="blocSelected.length > 0">
            {{
              t(
                "session.bloc.count",
                { count: blocSelected.length },
                blocSelected.length,
              )
            }}<span class="text-muted font-normal">: {{ blocCodes }}</span>
          </template>
          <span v-else class="text-muted font-normal">
            {{ t("session.bloc.none") }}
          </span>
        </p>
        <template v-if="session.inControl.value">
          <UButton
            v-if="blocProjected"
            size="sm"
            color="neutral"
            variant="outline"
            class="max-sm:hidden"
            icon="i-lucide-monitor-off"
            :label="t('session.bloc.unproject')"
            :loading="liveBusy"
            @click="session.unprojectBloc()"
          />
          <UButton
            v-else
            size="sm"
            color="neutral"
            variant="outline"
            class="max-sm:hidden"
            icon="i-lucide-monitor-up"
            :label="t('session.bloc.project')"
            :loading="liveBusy"
            :disabled="blocSelected.length === 0 || !session.inSession.value"
            @click="session.projectBloc(blocSelected)"
          />
        </template>
        <UButton
          size="sm"
          color="success"
          icon="i-lucide-check-check"
          :aria-label="t('session.bloc.approve')"
          :disabled="blocSelected.length === 0 || !session.inSession.value"
          @click="session.openAssent(blocSelected)"
        >
          <span class="sm:hidden">{{ t("session.actions.assent") }}</span>
          <span class="max-sm:hidden">{{ t("session.bloc.approve") }}</span>
        </UButton>
        <!-- One vote on the whole bloc (user's decision of 2026-11-21). -->
        <UButton
          size="sm"
          color="neutral"
          variant="outline"
          class="max-sm:hidden"
          icon="i-lucide-gavel"
          :label="t('session.blocVote.open')"
          :disabled="blocSelected.length < 2 || !session.inSession.value"
          @click="session.openBlocVote(blocSelected)"
        />
        <!-- Two or more amendments put to a vote between alternatives
             (user's decision of 2026-11-20). -->
        <UButton
          size="sm"
          color="neutral"
          variant="outline"
          class="max-sm:hidden"
          icon="i-lucide-scale"
          :label="t('session.alternatives.open')"
          :disabled="
            (blocSelected.length < 2 && !session.roomAlternatives.value) ||
            !session.inSession.value
          "
          @click="session.openAlternatives(blocSelected)"
        />
        <UButton
          size="sm"
          color="neutral"
          variant="ghost"
          class="max-sm:hidden"
          :label="t('common.cancel')"
          @click="session.cancelBloc()"
        />
        <UDropdownMenu :items="blocMoreItems" :content="{ align: 'end' }">
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            class="sm:hidden"
            icon="i-lucide-ellipsis"
            :label="t('session.now.more')"
          />
        </UDropdownMenu>
      </div>

      <!-- Not validated by the Secretaría yet: outside the debate, folded away. -->
      <section
        v-if="awaitingValidation.length > 0"
        :aria-label="
          t(
            'session.queue.validationTitle',
            { count: awaitingValidation.length },
            awaitingValidation.length,
          )
        "
      >
        <UCollapsible
          v-model:open="validationOpen"
          class="border-default rounded-xl border"
          :ui="{ content: 'space-y-3 px-3 pb-3' }"
        >
          <UButton
            color="neutral"
            variant="ghost"
            block
            icon="i-lucide-hourglass"
            trailing-icon="i-lucide-chevron-down"
            class="group justify-start rounded-xl p-3"
            :ui="{
              leadingIcon: 'self-start mt-0.5',
              trailingIcon:
                'ms-auto self-start mt-0.5 transition-transform duration-200 group-data-[state=open]:rotate-180 motion-reduce:transition-none',
            }"
          >
            <span class="flex min-w-0 flex-col items-start text-start">
              <span class="text-highlighted font-semibold">
                {{
                  t(
                    "session.queue.validationTitle",
                    { count: awaitingValidation.length },
                    awaitingValidation.length,
                  )
                }}
              </span>
              <span
                v-if="validationDetail"
                class="text-muted text-xs font-normal"
              >
                {{ validationDetail }}
              </span>
            </span>
          </UButton>

          <template #content>
            <p class="text-muted text-sm">
              {{
                validatable.length > 0
                  ? t("session.queue.validationHintCanValidate")
                  : t("session.queue.validationHint")
              }}
            </p>
            <div
              v-if="validatable.length > 0"
              class="flex flex-wrap items-center gap-x-4 gap-y-2"
            >
              <UButton
                v-if="validatable.length >= 2"
                size="sm"
                color="primary"
                variant="soft"
                icon="i-lucide-badge-check"
                :label="
                  t(
                    'session.queue.validateAll',
                    { count: validatable.length },
                    validatable.length,
                  )
                "
                :loading="validating"
                @click="validateAll"
              />
              <UButton
                v-if="validationPath"
                :to="validationPath"
                target="_blank"
                size="sm"
                color="neutral"
                variant="link"
                class="px-0"
                trailing-icon="i-lucide-external-link"
                :label="t('session.queue.openValidation')"
                :aria-label="t('session.queue.openValidationNewTab')"
              />
            </div>
            <ul class="space-y-1.5">
              <li v-for="amendment in awaitingValidation" :key="amendment.id">
                <SessionQueueRow :amendment="amendment" />
              </li>
            </ul>
          </template>
        </UCollapsible>
      </section>

      <!-- The text the amendments change, under them: the Mesa reads it
           and the projection follows where it has it in view. -->
      <section
        v-if="takesAmendments"
        class="space-y-2 pt-2"
        aria-labelledby="session-queue-text-title"
      >
        <h2
          id="session-queue-text-title"
          class="text-highlighted text-base font-semibold"
        >
          {{
            t("session.queue.documentText", {
              title: document.reference ?? document.title,
            })
          }}
        </h2>
        <SessionDocumentPreview :document="document" />
      </section>
    </template>
  </section>
</template>
