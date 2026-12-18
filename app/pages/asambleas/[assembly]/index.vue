<script setup lang="ts">
import { DRIVE_SETTINGS_ANCHOR } from "~~/shared/constants/drive";
import { isReadOnlyRole } from "~~/shared/constants/roles";
import type { MeWorkDto } from "~~/shared/types/api";
import { isDocumentLeft, readNeighbours } from "~~/shared/utils/readMarks";
import {
  homeWorkForAssembly,
  homeWorkReviewPending,
  homeWorkTasks,
} from "~/components/home/-work";
import { warnedMilestoneKeys } from "~/components/calendar/-warnings";
import { driveLineOnOverview } from "~/composables/assembly/-drive";
import { welcomeAudience } from "~/components/shell/-welcome";
import { agendaItemPath } from "~/composables/document/agendaReturn";
import { documentPagePath } from "~/composables/document/documentLinks";
import { useAddDocument } from "~/composables/document/useAddDocument";
import { formatDateTime } from "~/utils/format";

/**
 * Assembly overview. At most three blocks stand in first plane, for every
 * role:
 *
 * 1. "Tareas pendientes": what the signed-in user has to do here. While documents can
 *    be presented, a strip says until when and offers "Añadir documento"
 *    ("Presentar documento" for members), which opens the new-document modal
 *    with the item to choose (useAddDocument); the editor comes back here,
 *    or with the modal open on the next item. Then, for the Secretaría, what
 *    waits for its review, and the user's tasks. With nothing to do the
 *    block is not there at all: an empty card saying so only pushed the
 *    agenda down. A read-only account (Otro, Invitado) reads one sentence
 *    saying the account can only read.
 * 2. The agenda summary with documents and amendment counts (each item
 *    opens its own page). Its header says how much of the published
 *    documentation the account still has to read, with "Seguir leyendo",
 *    which opens the first document with something left; each item says
 *    how much of that is under it. It is part of this block, never a
 *    fourth one. The header also offers "Descargar documentación", the
 *    package of everything published (ExportPackageDialog). On phones it
 *    lists the first six items, and its footer says how many more the full
 *    agenda holds, so the calendar under it stays near the top.
 * 3. Beside it on large screens, under it on phones, the calendar: the next
 *    milestone and its countdown in the header, then every milestone (with
 *    its warnings for managers). The key figures follow it in the same
 *    column, as one quiet list.
 * The calendar's warnings, for managers, are one quiet line on top that
 * counts the milestones to review and opens the calendar page, where each
 * warning is told in full; never a box per warning here.
 */

const { t, locale } = useI18n();

const assemblyLabel = useAssemblyLabel();
const localePath = useLocalePath();
/** The documentation package's dialog, from the agenda block's header. */
const packageOpen = ref(false);
const { me } = useMe();
const current = useCurrentAssembly();
const { assembly, sectionPath } = current;
const writable = useAssemblyWritable();
// Managers change the calendar and the agenda while the assembly takes
// changes: a closed one only an Admin (useAssemblyWritable).
const editable = computed(
  () => Boolean(assembly.value?.can.manage) && writable.value,
);

useHead({
  title: () =>
    [t("assembly.overview.title"), assemblyLabel(assembly.value)]
      .filter(Boolean)
      .join(" · "),
});

// Shared with the home page; asked before the agenda so both leave
// together, and never awaited, so the overview never waits for it; a
// failure only leaves these summaries out.
const { data: work, refresh: refreshWork } = useReadFetch<MeWorkDto>(
  "/api/me/work",
  { key: "me-work", lazy: true },
);

const {
  data: agenda,
  pending: agendaPending,
  error: agendaError,
  refresh: refreshAgenda,
} = await useAssemblyAgenda();

// Adding documents ----------------------------------------------------------

const addDocument = useAddDocument(agenda);

/**
 * Every kind that closes is past its own deadline (useAddDocument's
 * `closingSchedule`; for a member, the kinds it may present): the card says
 * when the last deadline closed instead of counting down. A candidacy still
 * goes after `documents_close`, so until then the card stays open for
 * whoever may present one. A report never closes, so the card still shows
 * then to managers and to a member who may present reports (the button
 * follows `schedule`), and says what can still be added.
 */
const documentsClosed = computed(() => !addDocument.closingSchedule.value.open);

/**
 * The date the card names: while open, the nearest deadline still ahead
 * (what it counts down to); once closed, the last one. Null without any.
 */
const documentsClose = computed(() => {
  const { next, last } = addDocument.closingSchedule.value;
  return documentsClosed.value ? last : next;
});

const now = useAppNow();

async function onDocumentCreated(): Promise<void> {
  await Promise.all([refreshAgenda(), refreshWork()]);
}

// Your work here ----------------------------------------------------------

current.onLive((events) => {
  if (
    events.some(
      (event) =>
        event.type === "poll" ||
        event.entityType === "document" ||
        event.entityType === "amendment",
    )
  ) {
    void refreshWork();
  }
});

const assemblyWork = computed(() =>
  work.value && assembly.value
    ? homeWorkForAssembly(work.value, assembly.value.id)
    : null,
);
const myTasks = computed(() =>
  assemblyWork.value ? homeWorkTasks(assemblyWork.value, now.value) : [],
);
const pendingReview = computed(
  () =>
    (assemblyWork.value
      ? homeWorkReviewPending(assemblyWork.value.review)
      : []
    )[0] ?? null,
);

/** Tasks shown here; the rest are on the home page. */
const TASK_LIMIT = 3;
const shownTasks = computed(() => myTasks.value.slice(0, TASK_LIMIT));
/** The tasks card: only while something waits for the user. */
const showMine = computed(() => myTasks.value.length > 0);

/**
 * Whether the account only reads: a guest with no permission of its own
 * (the welcome's rule, welcomeAudience).
 */
const isGuest = computed(() => {
  const account = me.value;
  return (
    !!account &&
    isReadOnlyRole(account.role) &&
    welcomeAudience(account) === "guest"
  );
});

/** The strip that offers to add a document, while it can be done. */
const canAddDocument = computed(
  () => addDocument.canAdd.value && addDocument.items.value.length > 0,
);

/**
 * A guest account with nothing here: it can only read, and the page says so
 * in one sentence once the work list is in.
 */
const readOnly = computed(
  () =>
    Boolean(assemblyWork.value) &&
    isGuest.value &&
    !canAddDocument.value &&
    !pendingReview.value &&
    !showMine.value,
);

/** Whether "Tareas pendientes" has anything to show. */
const showTodo = computed(
  () =>
    canAddDocument.value ||
    Boolean(pendingReview.value) ||
    showMine.value ||
    readOnly.value,
);

const tree = computed(() => buildAgendaTree(agenda.value?.items ?? []));
/**
 * The summary lists the root items only: each carries the totals and what
 * is left of its sub-items, and the footer opens the whole agenda.
 */
const rows = computed(() => tree.value);
/**
 * On a phone the list stacks above the calendar, so it shows the first
 * items only and the footer says how many more the full agenda holds: the
 * next deadline, in the calendar's header, stays within a screen or two.
 * Large screens list every root item, with the calendar beside them.
 */
const PHONE_ROWS = 6;
const rowsHiddenOnPhone = computed(() =>
  Math.max(0, rows.value.length - PHONE_ROWS),
);

/** Documents and amendments of every item, including its sub-items. */
const totals = computed(() =>
  agendaSubtreeTotals(agenda.value?.items ?? [], agenda.value?.documents ?? []),
);

const totalsFor = (itemId: string) =>
  totals.value.get(itemId) ?? { documents: 0, amendments: 0 };

// Reading ------------------------------------------------------------------

const marks = useReadMarks();
const readLeft = useReadLeftText(() => marks.progress.value);
/** There is something published to read, and the marks are in. */
const showReading = computed(
  () =>
    marks.marks.value !== null &&
    marks.progress.value.documents + marks.progress.value.amendments > 0,
);
/** Nothing marked yet: the button starts the reading instead of going on. */
const readingNotStarted = computed(
  () =>
    marks.progress.value.documentsLeft === marks.progress.value.documents &&
    marks.progress.value.amendmentsLeft === marks.progress.value.amendments,
);
/** The first document, in the order of the agenda, with something left. */
const nextToRead = computed(
  () =>
    readNeighbours(
      documentsInAgendaOrder(tree.value, agenda.value?.documents ?? []).filter(
        (document) => marks.document(document.id) !== null,
      ),
      null,
      marks.index.value,
    ).nextLeft,
);
/** Documents and amendments left to read under every item. */
const leftByItem = computed(() =>
  agendaSubtreeLeft(tree.value, agenda.value?.documents ?? [], (id) => {
    const mark = marks.document(id);
    return (
      (mark && isDocumentLeft(mark) ? 1 : 0) +
      (marks.index.value.amendmentsLeft.get(id) ?? 0)
    );
  }),
);
const leftFor = (itemId: string) => leftByItem.value.get(itemId) ?? 0;

const stats = computed(() => {
  const documents = agenda.value?.documents ?? [];
  return {
    items: agenda.value?.items.length ?? 0,
    documents: documents.length,
    published: documents.filter((document) => document.status === "published")
      .length,
    amendments: documents.reduce(
      (total, document) => total + document.amendmentCount,
      0,
    ),
    openWindows: documents.filter(
      (document) =>
        document.amendable &&
        document.status === "published" &&
        document.window.open,
    ).length,
  };
});

/** One quiet line of figures; open amendment windows only when there are some. */
const figures = computed(() =>
  [
    {
      key: "items",
      value: stats.value.items,
      label: t("assembly.overview.stats.items", stats.value.items),
      hint: null as string | null,
    },
    {
      key: "documents",
      value: stats.value.documents,
      label: t("assembly.overview.stats.documents", stats.value.documents),
      // Only when some are not published yet: whoever reads only what is
      // published would always read "25 documentos (25 publicados)".
      hint:
        stats.value.published < stats.value.documents
          ? t(
              "assembly.overview.stats.published",
              { count: stats.value.published },
              stats.value.published,
            )
          : null,
    },
    {
      key: "amendments",
      value: stats.value.amendments,
      label: t("assembly.overview.stats.amendments", stats.value.amendments),
      hint: null,
    },
    {
      key: "windows",
      value: stats.value.openWindows,
      label: t("assembly.overview.stats.openWindows", stats.value.openWindows),
      hint: null,
    },
  ].filter((figure) => figure.key !== "windows" || figure.value > 0),
);

/** The copy in Drive, for managers only (nothing is asked otherwise). */
const { drive } = useAssemblyDrive();

/** The milestones the calendar warnings touch, each once. */
const warnedKeys = computed(() =>
  warnedMilestoneKeys(assembly.value?.calendarWarnings ?? []),
);
</script>

<template>
  <div v-if="assembly" class="mx-auto w-full max-w-7xl space-y-6">
    <!-- Capped (max-w-7xl) so that, on a wide screen, a text and its action
         stay close -->
    <h2 class="sr-only">{{ t("assembly.overview.title") }}</h2>

    <AssemblyClosedNotice />

    <!-- The calendar's warnings: one quiet line for managers; each warning,
         with what it breaks, is on the calendar page -->
    <p
      v-if="editable && warnedKeys.length > 0"
      class="flex items-start gap-2 text-sm"
      data-testid="overview-calendar-warnings"
    >
      <UIcon
        name="i-lucide-triangle-alert"
        class="text-warning mt-0.5 size-4 shrink-0"
        aria-hidden="true"
      />
      <ULink
        :to="sectionPath('calendario')"
        class="text-default hover:text-primary underline underline-offset-2"
      >
        {{
          t(
            "assembly.overview.calendarWarnings",
            { count: warnedKeys.length },
            warnedKeys.length,
          )
        }}
      </ULink>
    </p>

    <!-- The copy in Google Drive: one quiet line for managers, leading to
         its panel in the settings -->
    <AssemblyDriveLine
      v-if="drive && driveLineOnOverview(drive, assembly.status)"
      :drive="drive"
      :status="assembly.status"
      :to="`${sectionPath('ajustes')}#${DRIVE_SETTINGS_ANCHOR}`"
    />

    <!-- 1. What the user has to do here -->
    <section
      v-if="showTodo"
      class="space-y-3"
      aria-labelledby="overview-todo-title"
      data-testid="overview-todo"
    >
      <h3 id="overview-todo-title" class="text-highlighted font-semibold">
        {{ t("assembly.overview.todo.title") }}
      </h3>

      <!-- Documents can be presented: until when, and the way to add one -->
      <div
        v-if="canAddDocument"
        class="border-default flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4"
        role="group"
        aria-labelledby="overview-add-document-title"
        data-testid="overview-add-document"
      >
        <div class="min-w-0 space-y-1">
          <h4
            id="overview-add-document-title"
            class="text-highlighted flex items-start gap-2 font-semibold"
          >
            <UIcon
              name="i-lucide-file-plus"
              class="text-primary mt-0.5 size-5 shrink-0"
              aria-hidden="true"
            />
            {{
              documentsClosed
                ? t("assembly.overview.addDocument.closedTitle")
                : t("assembly.overview.addDocument.title")
            }}
          </h4>
          <p
            v-if="documentsClose && documentsClosed"
            class="text-muted text-sm"
          >
            {{
              t(
                addDocument.manager.value
                  ? "assembly.overview.addDocument.closed"
                  : "assembly.overview.addDocument.closedReports",
                {
                  date: formatDateTime(documentsClose, {
                    style: "long",
                    locale,
                  }),
                },
              )
            }}
          </p>
          <p v-else-if="documentsClose" class="text-muted text-sm">
            {{
              t("assembly.overview.addDocument.until", {
                date: formatDateTime(documentsClose, { style: "long", locale }),
              })
            }}
            <CommonCountdown
              :to="documentsClose"
              :urgent-hours="48"
              icon="i-lucide-hourglass"
            />
          </p>
        </div>
        <UButton
          icon="i-lucide-file-plus"
          :label="
            addDocument.manager.value
              ? t('agenda.newDocument.title')
              : t('agenda.newDocument.submitTitle')
          "
          @click="addDocument.openFor(null)"
        />
      </div>

      <!-- Your part in this assembly -->
      <div
        v-if="pendingReview || showMine"
        class="grid gap-4"
        :class="pendingReview && showMine ? 'lg:grid-cols-2' : ''"
      >
        <HomeReviewCard
          v-if="pendingReview"
          :review="pendingReview"
          :title="t('assembly.overview.review.title')"
          :heading-level="4"
          :primary="!canAddDocument"
        />

        <UCard
          v-if="showMine"
          as="section"
          aria-labelledby="overview-tasks-title"
          :ui="{
            body: 'p-4 sm:p-5',
            header: 'p-4 sm:px-5',
            footer: 'p-4 sm:px-5',
          }"
        >
          <template #header>
            <h4
              id="overview-tasks-title"
              class="text-highlighted flex items-center gap-2 font-semibold"
            >
              <UIcon
                name="i-lucide-list-todo"
                class="text-primary size-5 shrink-0"
                aria-hidden="true"
              />
              {{ t("assembly.overview.tasks.title") }}
            </h4>
          </template>

          <HomeTaskList
            :tasks="shownTasks"
            :show-assembly="false"
            compact
            :primary="!pendingReview && !canAddDocument"
          />

          <template #footer>
            <UButton
              variant="link"
              color="neutral"
              trailing-icon="i-lucide-arrow-right"
              class="px-0"
              :to="localePath('/')"
              :label="
                myTasks.length > shownTasks.length
                  ? t(
                      'assembly.overview.tasks.more',
                      { count: myTasks.length - shownTasks.length },
                      myTasks.length - shownTasks.length,
                    )
                  : t('assembly.overview.tasks.all')
              "
            />
          </template>
        </UCard>
      </div>

      <p
        v-if="readOnly"
        class="border-default text-default flex items-start gap-3 rounded-lg border p-4 text-sm"
        data-testid="overview-read-only"
      >
        <UIcon
          name="i-lucide-eye"
          class="text-muted mt-0.5 size-4 shrink-0"
          aria-hidden="true"
        />
        <span>{{ t("assembly.overview.todo.readOnly") }}</span>
      </p>
    </section>

    <ExportPackageDialog
      v-model:open="packageOpen"
      :api-base="current.apiBase.value"
    />

    <AgendaNewDocumentModal
      v-model:open="addDocument.open.value"
      :api-base="current.apiBase.value"
      :base-path="sectionPath()"
      :items="addDocument.items.value"
      :item-id="addDocument.itemId.value"
      :mode="addDocument.mode.value"
      origin="home"
      @created="onDocumentCreated"
    />

    <!-- 2. Agenda summary and, beside it, the calendar -->
    <div class="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <UCard as="section" aria-labelledby="overview-agenda-title">
        <template #header>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <h3
                id="overview-agenda-title"
                class="text-highlighted font-semibold"
              >
                {{ t("assembly.overview.agendaTitle") }}
              </h3>
              <UBadge
                v-if="!assembly.agendaFinalizedAt"
                color="neutral"
                variant="subtle"
                size="md"
                :label="t('agenda.provisional')"
              />
            </div>
            <UButton
              v-if="assembly.status !== 'draft'"
              size="sm"
              color="neutral"
              variant="link"
              class="px-0"
              icon="i-lucide-folder-down"
              :label="t('assembly.package.button')"
              data-testid="overview-package"
              @click="packageOpen = true"
            />
          </div>
          <!-- How much of the documentation is left to read -->
          <div
            v-if="showReading"
            class="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-sm"
            data-testid="overview-reading"
          >
            <p v-if="readLeft" class="text-default">
              {{ t("readMarks.overview.left", { items: readLeft }) }}
            </p>
            <p v-else class="text-muted flex items-center gap-1.5">
              <UIcon
                name="i-lucide-check-check"
                class="text-success size-4 shrink-0"
                aria-hidden="true"
              />
              {{ t("readMarks.allRead") }}
            </p>
            <UButton
              v-if="nextToRead"
              size="sm"
              variant="soft"
              trailing-icon="i-lucide-arrow-right"
              :label="
                readingNotStarted
                  ? t('readMarks.overview.start')
                  : t('readMarks.overview.resume')
              "
              :to="documentPagePath(sectionPath(), nextToRead.slug)"
              data-testid="overview-reading-next"
            />
          </div>
        </template>

        <div v-if="agendaPending && !agenda" class="space-y-2" role="status">
          <span class="sr-only">{{ t("agenda.loading") }}</span>
          <USkeleton
            v-for="index in 5"
            :key="index"
            aria-hidden="true"
            class="h-8 w-full"
          />
        </div>
        <UAlert
          v-else-if="agendaError && !agenda"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          :title="t('agenda.loadError')"
          :actions="[
            {
              label: t('agenda.retry'),
              color: 'neutral',
              variant: 'outline',
              onClick: () => {
                void refreshAgenda();
              },
            },
          ]"
        />
        <CommonEmptyState
          v-else-if="rows.length === 0"
          icon="i-lucide-list-tree"
          :title="t('agenda.emptyTitle')"
          :description="t('agenda.emptyDescription')"
          size="sm"
        >
          <template v-if="editable" #action>
            <UButton
              size="sm"
              icon="i-lucide-plus"
              :label="t('agenda.addItem')"
              :to="sectionPath('orden-del-dia')"
            />
          </template>
        </CommonEmptyState>
        <ol v-else class="divide-default @container -my-2 divide-y">
          <!-- Counters under the title, or in a column of their own when
               the list is wide enough for both. Kept inside the list: a
               comment between v-if branches becomes part of the next branch
               on the client and not on the server (a hydration mismatch). -->
          <li
            v-for="(row, index) in rows"
            :key="row.item.id"
            class="hover:bg-elevated/50 focus-within:bg-elevated/50 relative -mx-2 grid items-start gap-x-3 gap-y-1 px-2 py-2 @xl:grid-cols-[minmax(0,1fr)_auto]"
            :class="
              index >= PHONE_ROWS
                ? 'max-lg:hidden'
                : index === PHONE_ROWS - 1
                  ? 'max-lg:border-b-0'
                  : ''
            "
          >
            <!-- The link covers its row, so the whole row opens the item;
                 the focus ring stays on the title -->
            <NuxtLink
              :to="agendaItemPath(sectionPath(), row.item)"
              class="text-default hover:text-primary focus-visible:outline-primary min-w-0 justify-self-start rounded-sm font-medium after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              <AgendaItemNumber
                :number="row.number"
                class="text-primary me-1.5"
              />
              <span class="break-words">{{ row.item.title }}</span>
            </NuxtLink>
            <span
              v-if="totalsFor(row.item.id).documents > 0"
              class="text-muted flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums @xl:flex-nowrap @xl:justify-self-end"
            >
              <span class="inline-flex items-center gap-1">
                <UIcon
                  name="i-lucide-file"
                  class="size-3.5 shrink-0"
                  aria-hidden="true"
                />
                {{
                  t(
                    "assembly.overview.documentCount",
                    { count: totalsFor(row.item.id).documents },
                    totalsFor(row.item.id).documents,
                  )
                }}
              </span>
              <span class="inline-flex items-center gap-1">
                <UIcon
                  name="i-lucide-message-square-diff"
                  class="size-3.5 shrink-0"
                  aria-hidden="true"
                />
                {{
                  t(
                    "assembly.overview.amendmentCount",
                    { count: totalsFor(row.item.id).amendments },
                    totalsFor(row.item.id).amendments,
                  )
                }}
              </span>
              <span
                v-if="leftFor(row.item.id) > 0"
                class="text-default inline-flex items-center gap-1.5"
                data-testid="agenda-item-left"
              >
                <span
                  class="bg-primary size-2 shrink-0 rounded-full"
                  aria-hidden="true"
                />
                {{
                  t(
                    "readMarks.itemLeft",
                    { count: leftFor(row.item.id) },
                    leftFor(row.item.id),
                  )
                }}
              </span>
            </span>
          </li>
        </ol>

        <template #footer>
          <UButton
            variant="link"
            trailing-icon="i-lucide-arrow-right"
            :to="sectionPath('orden-del-dia')"
            class="px-0"
          >
            <span v-if="rowsHiddenOnPhone > 0" class="lg:hidden">{{
              t(
                "assembly.overview.openAgendaMore",
                { count: rowsHiddenOnPhone },
                rowsHiddenOnPhone,
              )
            }}</span>
            <span :class="rowsHiddenOnPhone > 0 ? 'max-lg:hidden' : ''">{{
              t("assembly.overview.openAgenda")
            }}</span>
          </UButton>
        </template>
      </UCard>

      <!-- 3. The calendar: what comes next, then every milestone; the
           figures under it -->
      <div class="min-w-0 space-y-6">
        <UCard
          as="section"
          aria-labelledby="overview-calendar-title"
          data-testid="overview-calendar"
        >
          <template #header>
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3
                id="overview-calendar-title"
                class="text-highlighted font-semibold"
              >
                {{ t("assembly.overview.calendarTitle") }}
              </h3>
              <span
                v-if="assembly.nextMilestone"
                class="text-muted flex flex-wrap items-center gap-1 text-sm"
              >
                {{ t(`calendar.milestones.${assembly.nextMilestone.key}`) }}
                <CommonCountdown
                  :to="assembly.nextMilestone.at"
                  icon="i-lucide-hourglass"
                  :urgent-hours="72"
                />
              </span>
              <span v-else class="text-muted text-sm">
                {{ t("assembly.overview.next.none") }}
              </span>
            </div>
          </template>
          <CalendarMilestoneTimeline
            :milestones="assembly.milestones"
            :start-date="assembly.startDate"
            :warned-keys="editable ? warnedKeys : []"
          />
          <template #footer>
            <UButton
              variant="link"
              trailing-icon="i-lucide-arrow-right"
              :label="
                editable
                  ? t('assembly.overview.editCalendar')
                  : t('assembly.overview.next.open')
              "
              :to="sectionPath('calendario')"
              class="px-0"
            />
          </template>
        </UCard>

        <!-- Key figures -->
        <UCard
          as="section"
          aria-labelledby="overview-figures-title"
          data-testid="overview-figures"
        >
          <template #header>
            <h3
              id="overview-figures-title"
              class="text-highlighted flex items-center gap-2 font-semibold"
            >
              <UIcon
                name="i-lucide-chart-no-axes-column"
                class="text-primary size-5 shrink-0"
                aria-hidden="true"
              />
              {{ t("assembly.overview.statsLabel") }}
            </h3>
          </template>
          <div v-if="agendaPending && !agenda" class="space-y-2" role="status">
            <span class="sr-only">{{ t("assembly.overview.loading") }}</span>
            <USkeleton
              v-for="index in 3"
              :key="index"
              aria-hidden="true"
              class="h-6 w-full"
            />
          </div>
          <ul v-else class="text-muted space-y-2 text-sm">
            <li
              v-for="figure in figures"
              :key="figure.key"
              class="flex flex-wrap items-baseline gap-x-1.5"
            >
              <span
                class="text-highlighted min-w-8 text-lg font-semibold tabular-nums"
              >
                {{ figure.value }}
              </span>
              <span>{{ figure.label }}</span>
              <span v-if="figure.hint" class="text-dimmed"
                >({{ figure.hint }})</span
              >
            </li>
          </ul>
        </UCard>
      </div>
    </div>
  </div>
</template>
