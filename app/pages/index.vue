<script setup lang="ts">
import { createReusableTemplate } from "@vueuse/core";
import { isReadOnlyRole } from "~~/shared/constants/roles";
import type {
  AssemblyListDto,
  AssemblySummaryDto,
  MeWorkDto,
} from "~~/shared/types/api";
import {
  homeNextDeadline,
  homeWorkReviewPending,
  homeWorkTasks,
  homeWorkUpdates,
} from "~/components/home/-work";
import { assemblyWallClock } from "~~/shared/utils/dates";
import { welcomeAudience } from "~/components/shell/-welcome";
import { assemblyPath, projectionPath } from "~/composables/assembly/-sections";

/**
 * Home: what the signed-in user has to do (GET /api/me/work: expected
 * documents, corrections, drafts, the transactionals over their amendments
 * waiting for their answer and, for main presenters, the amendments to
 * answer), where their documents and amendments stand, the Secretaría's
 * pending review per assembly, a live-session banner that leads to the
 * live view and the upcoming assemblies. What others decided about their
 * work is in «Avisos» (ShellNotices), on every page, never here too.
 *
 * At most three blocks stand in first plane, for every role: "Tareas pendientes"
 * (the Secretaría's pending review and the user's tasks), "Lo siguiente"
 * (the next deadline of the calendar, one line that opens that calendar)
 * and the upcoming assemblies; with nothing to do, "Tareas pendientes"
 * goes last on the page instead. The rest stays one click away in a folded
 * section under them (HomeFold): the user's documents and amendments; the
 * administration pages hang from the sidebar only. A read-only account
 * (Otro, Invitado) with nothing to
 * do reads one sentence saying the account can only read, with the account
 * in use and «Cambiar de cuenta», instead of an empty "Tareas pendientes".
 * The work list never holds the page: it loads after the page shows, with a
 * skeleton in its place.
 */

const { t, locale } = useI18n();
const assemblyLabel = useAssemblyLabel();
const localePath = useLocalePath();
const { me, member, impersonation } = useMe();

useHead({ title: () => t("home.title") });

// The work list is not awaited (lazy): «Tareas pendientes» shows its
// skeleton (workLoading) while GET /api/me/work, the heaviest read of the
// page, comes, so the page never waits for it; it leaves before the
// assemblies' request. Each request fails on its own: a missing work list
// never hides the assemblies, or the reverse.
const workFetch = useReadFetch<MeWorkDto>("/api/me/work", {
  key: "me-work",
  lazy: true,
});
// The list is sorted by start date, newest first, so every assembly still
// to come (and any in session) is on the first page.
const assembliesFetch = await useReadFetch<AssemblyListDto>("/api/assemblies", {
  key: "home-assemblies",
  query: { page: 1 },
});
const { data, status, error, refresh } = assembliesFetch;
const {
  data: work,
  status: workStatus,
  error: workError,
  refresh: refreshWork,
} = workFetch;

// The shared clock: the greeting, the date, deadlines and the upcoming list
// follow it.
const now = useAppNow();

const assemblies = computed(() => data.value?.items ?? []);

const inSession = computed(() =>
  assemblies.value.filter((item) => item.status === "in_session"),
);

/** The next few assemblies; the full list is one click away. */
const UPCOMING_LIMIT = 4;

/**
 * Those not finished yet, the one in session included: it stays listed
 * under the live banner as well, so the list never reads empty while an
 * assembly is under way (user's decision of 2026-11-19).
 */
const upcoming = computed<AssemblySummaryDto[]>(() =>
  assemblies.value
    .filter(
      (item) =>
        item.status !== "closed" &&
        (item.status === "in_session" ||
          new Date(item.endDate).getTime() >= now.value),
    )
    .sort(
      (a, b) =>
        new Date(a.startDate).getTime() - new Date(b.startDate).getTime(),
    )
    .slice(0, UPCOMING_LIMIT),
);

const loading = computed(
  () => status.value === "pending" && assemblies.value.length === 0,
);

// Work ------------------------------------------------------------------

/**
 * The tab shown again reads the work list again (UXM-8): a transactional
 * presented meanwhile asks for the user's answer, and an old tab of Inicio
 * would not say so. At most once a minute, and never over a read in
 * flight.
 */
const WORK_REFRESH_MS = 60_000;
let workReadAt = Date.now();
const visibility = useDocumentVisibility();
watch(visibility, (state) => {
  if (state !== "visible" || workStatus.value === "pending") return;
  if (Date.now() - workReadAt < WORK_REFRESH_MS) return;
  workReadAt = Date.now();
  void refreshWork();
});

const tasks = computed(() =>
  work.value ? homeWorkTasks(work.value, now.value) : [],
);
const updates = computed(() => (work.value ? homeWorkUpdates(work.value) : []));
const review = computed(() =>
  work.value ? homeWorkReviewPending(work.value.review) : [],
);
const workLoading = computed(
  () => workStatus.value === "pending" && !work.value,
);
const nothingToDo = computed(
  () => tasks.value.length === 0 && review.value.length === 0,
);
/**
 * A guest account with nothing to do: it can only read, and the page says
 * so in one sentence. A guest given a permission of its own (the welcome's
 * rule, welcomeAudience), or linked to a member, gets the normal "Tareas pendientes".
 */
const readOnly = computed(
  () =>
    !!me.value &&
    isReadOnlyRole(me.value.role) &&
    welcomeAudience(me.value) === "guest" &&
    !member.value &&
    nothingToDo.value,
);

/**
 * Under that sentence, the account in use and «Cambiar de cuenta»: it signs
 * out to the login page, where Google offers its account picker
 * (`prompt: "select_account"`), so whoever entered with a personal account
 * can come back with the one the Intranet knows. Not while an Admin acts as
 * this account: signing out would end the Admin's own session (the user
 * menu offers «Volver a mi cuenta» instead).
 */
const { signOut } = useAuth();
const switchingAccount = ref(false);
async function switchAccount(): Promise<void> {
  if (switchingAccount.value) return;
  switchingAccount.value = true;
  try {
    await signOut();
  } finally {
    switchingAccount.value = false;
  }
}
/**
 * With nothing to do, "Tareas pendientes" (or the read-only sentence) goes
 * to the end of the page, in the DOM too, so the reading order follows
 * what is seen. While loading or failing it stays first.
 */
const todoLast = computed(
  () =>
    nothingToDo.value &&
    !workLoading.value &&
    !(workError.value && !work.value),
);
const [DefineTodo, ReuseTodo] = createReusableTemplate();

// What comes next in the calendar ------------------------------------------

/** The assembly whose next deadline comes first, if any is ahead. */
const nextDeadline = computed(() =>
  homeNextDeadline(assemblies.value, now.value),
);

// With an assembly in session, following it is the screen's main action:
// the work below keeps secondary buttons.
const workIsPrimary = computed(() => inSession.value.length === 0);

// Greeting --------------------------------------------------------------

// The whole name: many accounts belong to a body ("Vocalía de ..."), whose
// first word alone says nothing.
const displayName = computed(() => me.value?.name?.trim() ?? "");

// The hour on the assemblies' clock (Europe/Madrid), whatever the device
// or the UI's language says.
// Each key written whole, so a search finds it (ARQ-37).
const GREETING_KEYS = {
  morning: {
    named: "home.greeting.morning",
    anonymous: "home.greeting.morningAnonymous",
  },
  afternoon: {
    named: "home.greeting.afternoon",
    anonymous: "home.greeting.afternoonAnonymous",
  },
  evening: {
    named: "home.greeting.evening",
    anonymous: "home.greeting.eveningAnonymous",
  },
} as const;

const greetingKeys = computed(() => {
  const { hour } = assemblyWallClock(now.value);
  if (hour >= 6 && hour < 14) return GREETING_KEYS.morning;
  if (hour >= 14 && hour < 21) return GREETING_KEYS.afternoon;
  return GREETING_KEYS.evening;
});

const greeting = computed(() =>
  displayName.value
    ? t(greetingKeys.value.named, { name: displayName.value })
    : t(greetingKeys.value.anonymous),
);

const today = computed(() => formatDate(now.value, { locale: locale.value }));
</script>

<template>
  <UDashboardPanel id="home">
    <template #header>
      <UDashboardNavbar :title="t('home.title')">
        <template #toggle>
          <ShellNavbarToggle />
        </template>
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="mx-auto flex w-full max-w-4xl flex-col gap-6 lg:gap-8">
        <header>
          <h2
            class="text-highlighted text-xl font-bold text-balance sm:text-3xl"
          >
            {{ greeting }}
          </h2>
          <p class="text-muted mt-1 text-sm first-letter:uppercase">
            {{ today }}
          </p>
        </header>

        <section
          v-if="inSession.length > 0"
          aria-labelledby="home-live-title"
          class="flex flex-col gap-3"
        >
          <h2
            id="home-live-title"
            class="text-highlighted flex items-center gap-2 text-lg font-semibold"
          >
            <span class="relative flex size-2.5" aria-hidden="true">
              <span
                class="bg-error absolute inline-flex size-full animate-ping rounded-full opacity-75 motion-reduce:animate-none"
              />
              <span
                class="bg-error relative inline-flex size-2.5 rounded-full"
              />
            </span>
            {{ t("home.live.title") }}
          </h2>

          <div
            v-for="assembly in inSession"
            :key="assembly.id"
            class="bg-success/5 ring-success/40 flex flex-col gap-4 rounded-lg p-4 ring sm:flex-row sm:items-center sm:justify-between sm:p-5"
          >
            <div class="min-w-0">
              <p class="text-highlighted text-xl font-semibold">
                {{ assemblyLabel(assembly) }}
              </p>
              <p class="text-toned mt-0.5 text-sm">
                {{ assembly.location }}
              </p>
            </div>
            <div class="flex flex-wrap gap-2">
              <UButton
                :to="localePath(assemblyPath(assembly.slug, 'live'))"
                icon="i-lucide-radio"
                color="success"
              >
                {{ t("home.live.follow") }}
              </UButton>
              <UButton
                :to="projectionPath(assembly.slug)"
                target="_blank"
                icon="i-lucide-presentation"
                color="neutral"
                variant="outline"
                trailing-icon="i-lucide-external-link"
                :aria-label="t('home.live.projectionNewTab')"
              >
                {{ t("home.live.projection") }}
              </UButton>
            </div>
          </div>
        </section>

        <!-- 1. What the user has to do: first, or last once there is nothing -->
        <DefineTodo>
          <div
            v-if="readOnly && !workLoading && !(workError && !work)"
            class="border-default text-default flex items-start gap-3 rounded-lg border p-4 text-sm"
            data-testid="home-read-only"
          >
            <UIcon
              name="i-lucide-eye"
              class="text-muted mt-0.5 size-4 shrink-0"
              aria-hidden="true"
            />
            <div class="min-w-0 space-y-2">
              <p>{{ t("home.readOnly") }}</p>
              <div
                v-if="!impersonation"
                class="flex flex-wrap items-center gap-x-3 gap-y-1"
              >
                <span class="text-muted wrap-anywhere">{{
                  t("home.readOnlyAccount", { email: me?.email ?? "" })
                }}</span>
                <UButton
                  size="sm"
                  color="neutral"
                  variant="link"
                  class="px-0"
                  icon="i-lucide-log-out"
                  :loading="switchingAccount"
                  :label="t('home.switchAccount')"
                  data-testid="home-switch-account"
                  @click="switchAccount"
                />
              </div>
            </div>
          </div>

          <section
            v-else
            aria-labelledby="home-todo-title"
            class="flex flex-col gap-3"
          >
            <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2
                id="home-todo-title"
                class="text-highlighted text-lg font-semibold"
              >
                {{ t("home.todo.title") }}
              </h2>
              <p
                v-if="tasks.length > 0"
                class="text-muted text-sm"
                role="status"
              >
                {{
                  t("home.todo.count", { count: tasks.length }, tasks.length)
                }}
              </p>
            </div>

            <div
              v-if="workLoading"
              class="ring-default space-y-4 rounded-lg p-4 ring"
              role="status"
            >
              <span class="sr-only">{{ t("home.todo.loading") }}</span>
              <div v-for="n in 2" :key="n" class="flex gap-3">
                <USkeleton
                  aria-hidden="true"
                  class="size-8 shrink-0 rounded-full"
                />
                <div class="flex-1 space-y-2">
                  <USkeleton aria-hidden="true" class="h-4 w-1/2" />
                  <USkeleton aria-hidden="true" class="h-4 w-3/4" />
                </div>
              </div>
            </div>

            <UAlert
              v-else-if="workError && !work"
              color="error"
              variant="subtle"
              icon="i-lucide-circle-alert"
              :title="t('home.todo.loadFailed')"
              :actions="[
                {
                  label: t('home.retry'),
                  color: 'error',
                  variant: 'outline',
                  onClick: () => refreshWork(),
                },
              ]"
            />

            <template v-else>
              <ul
                v-if="review.length > 0"
                class="grid gap-4"
                :class="review.length > 1 ? 'sm:grid-cols-2' : ''"
              >
                <li v-for="(entry, index) in review" :key="entry.assembly.id">
                  <HomeReviewCard
                    :review="entry"
                    :heading-level="3"
                    :primary="workIsPrimary && index === 0"
                  />
                </li>
              </ul>

              <UCard v-if="tasks.length > 0">
                <HomeTaskList
                  :tasks="tasks"
                  :primary="workIsPrimary && review.length === 0"
                />
              </UCard>

              <CommonEmptyState
                v-if="nothingToDo"
                icon="i-lucide-circle-check-big"
                :title="t('home.todo.emptyTitle')"
                :description="
                  member
                    ? t('home.todo.emptyDescription')
                    : t('home.todo.emptyNoMember')
                "
                variant="outline"
                size="sm"
              />
            </template>
          </section>
        </DefineTodo>
        <ReuseTodo v-if="!todoLast" />

        <!-- 2. What comes next in the calendar: one line -->
        <section
          v-if="nextDeadline?.nextMilestone"
          aria-labelledby="home-next-title"
          class="flex flex-col gap-3"
        >
          <h2
            id="home-next-title"
            class="text-highlighted text-lg font-semibold"
          >
            {{ t("home.next.title") }}
          </h2>
          <div
            class="border-default flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4"
            data-testid="home-next-deadline"
          >
            <div class="flex min-w-0 items-start gap-3">
              <UIcon
                name="i-lucide-calendar-clock"
                class="text-primary mt-0.5 size-5 shrink-0"
                aria-hidden="true"
              />
              <div class="min-w-0 space-y-0.5">
                <p class="text-highlighted font-medium">
                  {{
                    t(`calendar.milestones.${nextDeadline.nextMilestone.key}`)
                  }}
                </p>
                <p
                  class="text-muted flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm"
                >
                  <span>
                    {{
                      t("home.next.when", {
                        assembly: assemblyLabel(nextDeadline),
                        date: formatDateTime(nextDeadline.nextMilestone.at, {
                          style: "long",
                          locale,
                        }),
                      })
                    }}
                  </span>
                  <CommonCountdown
                    :to="nextDeadline.nextMilestone.at"
                    :urgent-hours="72"
                    icon="i-lucide-hourglass"
                  />
                </p>
              </div>
            </div>
            <UButton
              :to="localePath(assemblyPath(nextDeadline.slug, 'calendar'))"
              color="neutral"
              variant="outline"
              trailing-icon="i-lucide-arrow-right"
              :label="t('home.next.calendar')"
              :aria-label="
                t('home.next.calendarOf', {
                  assembly: assemblyLabel(nextDeadline),
                })
              "
            />
          </div>
        </section>

        <!-- 3. Upcoming assemblies -->
        <section
          aria-labelledby="home-upcoming-title"
          class="flex flex-col gap-3"
        >
          <div class="flex items-center justify-between gap-3">
            <h2
              id="home-upcoming-title"
              class="text-highlighted text-lg font-semibold"
            >
              {{ t("home.upcoming.title") }}
            </h2>
            <UButton
              :to="localePath('/asambleas')"
              color="neutral"
              variant="link"
              trailing-icon="i-lucide-arrow-right"
            >
              {{ t("home.upcoming.all") }}
            </UButton>
          </div>

          <UAlert
            v-if="error"
            color="error"
            variant="subtle"
            icon="i-lucide-circle-alert"
            :title="t('home.loadFailed')"
            :actions="[
              {
                label: t('home.retry'),
                color: 'error',
                variant: 'outline',
                onClick: () => refresh(),
              },
            ]"
          />

          <ul
            v-else-if="loading"
            class="grid gap-4 sm:grid-cols-2"
            :aria-label="t('home.loading')"
            aria-busy="true"
          >
            <li
              v-for="n in 2"
              :key="n"
              class="ring-default space-y-3 rounded-lg p-5 ring"
            >
              <div class="flex justify-between gap-3">
                <USkeleton aria-hidden="true" class="h-6 w-28" />
                <USkeleton aria-hidden="true" class="h-5 w-20" />
              </div>
              <USkeleton aria-hidden="true" class="h-4 w-48" />
              <USkeleton aria-hidden="true" class="h-4 w-40" />
            </li>
          </ul>

          <CommonEmptyState
            v-else-if="upcoming.length === 0"
            icon="i-lucide-calendar-off"
            :title="t('home.upcoming.empty')"
            :description="t('home.upcoming.emptyDescription')"
            variant="outline"
            size="sm"
          />

          <ul v-else class="grid gap-4 sm:grid-cols-2">
            <li v-for="assembly in upcoming" :key="assembly.id">
              <AssemblyCard :assembly="assembly" :heading-level="3" />
            </li>
          </ul>
        </section>

        <!-- The rest, folded: one click away -->
        <div class="flex flex-col gap-3" data-testid="home-more">
          <!-- Where the rest stands -->
          <HomeFold
            v-if="updates.length > 0"
            id="mine"
            :title="t('home.mine.title')"
            icon="i-lucide-files"
            :count="updates.length"
          >
            <HomeUpdateList :updates="updates" />
          </HomeFold>
        </div>

        <ReuseTodo v-if="todoLast" />
      </div>
    </template>
  </UDashboardPanel>
</template>
