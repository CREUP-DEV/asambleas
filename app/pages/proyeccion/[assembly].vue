<script setup lang="ts">
import type {
  AgendaDto,
  AssemblyDto,
  DocumentAmendmentsDto,
  DocumentDto,
  HeadcountsDto,
  LiveStateDto,
  PartialDocumentAmendmentsDto,
  SpeakersDto,
} from "~~/shared/types/api";
import { errorStatus, useApi } from "~/composables/api/useApi";
import { partialAmendmentsRefetch } from "~/composables/amendment/partialAmendments";
import { keepLastGoodData, onlyForKey } from "~/composables/fetch/lastGoodData";
import { followLiveState } from "~/composables/live/-liveState";
import { useAppNow } from "~/composables/time/useAppNow";
import { useProjectionAttendance } from "~/composables/projection/useProjectionAttendance";
import { useProjectionClock } from "~/composables/projection/useProjectionClock";
import { useProjectionDisplay } from "~/composables/projection/useProjectionDisplay";
import { useProjectionFit } from "~/composables/projection/useProjectionFit";
import { useProjectionLists } from "~/composables/projection/useProjectionLists";
import { useProjectionLive } from "~/composables/projection/useProjectionLive";
import { useProjectionMesaPosition } from "~/composables/projection/useProjectionMesaPosition";
import { useProjectionOnScreen } from "~/composables/projection/useProjectionOnScreen";
import { useProjectionTally } from "~/composables/projection/useProjectionTally";
import { useProjectionVote } from "~/composables/projection/useProjectionVote";
import { agendaWithTitles } from "~/utils/agendaTitles";
import { OUTCOME_TEXT } from "~/utils/statusTone";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { ROOM_VIEW_QUERY } from "~~/shared/constants/roomView";
import { GLOBAL_REPLACE_ROOM_BLOCKS } from "~~/shared/utils/content/globalReplace";

/**
 * Projection screen for the room: chrome-free, large type, high contrast.
 * It shows what the Mesa puts in debate (a document with its text or its
 * PDF beside the agenda, an amendment with the blocks it changes, or a bloc
 * of amendments the Mesa proposes to approve together, each turning green
 * as it is approved), the
 * result of the last vote and the Mesa's message; when nothing is in
 * debate, the agenda. While the Mesa makes the speaking turns visible, a
 * band at the bottom shows who has the floor, for how long, and who is
 * next. An amendment on screen takes most of the screen, with the agenda
 * item and the document's amendments in a narrow column beside it. A secret
 * vote the Mesa is counting is announced (what is voted and its question)
 * with its running count or, when the Mesa shows it only at the end, a
 * line saying so. The header also shows the Mesa's latest headcount
 * (members present, quorum and the majorities it gives), for
 * transparency. It follows the live state and is open to every signed-in
 * user.
 *
 * It is opened on a Mesa account but read by the whole room: every read of
 * a Mesa account asks for the room view (`?view=room`), and the server
 * answers as an account that sees only what is public (roomView.ts). The
 * executive offices read as "CEA", nobody speaking for one is named, and
 * unpublished documents, amendments and agenda items stay out, except the
 * agenda item the Mesa itself puts on screen.
 *
 * Nobody watches the projector to reload it, so a failed refresh never
 * wipes the screen: every source keeps its last good data (and the footer
 * says it is not up to date) and is retried on its own until it loads
 * again, and the live stream stays keyed on the assembly id, reconnecting
 * and polling until the server is back. It keeps the screen on while it
 * is visible (a screen wake lock where the browser offers one).
 *
 * It is always in Spanish, the room's language, whoever opens it (ACC-7).
 */
// Spanish only, the room's and the official language (ACC-7): no
// /en/proyeccion route exists, so whoever opens it, in whatever language,
// reads it in Spanish (texts, dates, `<html lang>`). A literal: page meta is
// read when building; -projectionLocale.test.ts keeps it equal to
// DEFAULT_LOCALE. Old prefixed links redirect (nuxt.config routeRules), and
// opening it leaves the browser's language cookie as it was
// (plugins/projection-locale.client.ts).
definePageMeta({ layout: false, i18n: { locales: ["es"] } });

const route = useRoute();
const { t } = useI18n();
const assemblyLabel = useAssemblyLabel();
const alternativesText = useAlternativesVoteText();
const api = useApi();
const me = useMe();

const param = computed(() => String(route.params.assembly ?? ""));
const assemblyUrl = computed(
  () => `/api/assemblies/${encodeURIComponent(param.value)}`,
);

// Who opened the screen must be known before the first read.
await me.ensure();

/**
 * The room view, for the Mesa's reads (the server honours it only for
 * session:moderate). Anyone else already reads as themselves, which is
 * what they may see. While the account is unknown (/api/me failed) the page
 * asks for it anyway: a Mesa account never reads as itself here, and anyone
 * else gets a 403 until the account loads (then every source reads again).
 */
const roomView = computed(
  () => !me.loaded.value || me.can(PERMISSION_KEYS.SESSION_MODERATE),
);
const viewQuery = computed(() =>
  roomView.value ? { ...ROOM_VIEW_QUERY } : undefined,
);
/**
 * A read of the screen. The live state's, the document's and the
 * amendments' pass the signal useAsyncData hands them, so a refresh that
 * replaces one stops its download (REC-9).
 */
function read<T>(url: string, signal?: AbortSignal): Promise<T> {
  return api.get<T>(url, viewQuery.value, { signal });
}

/** Gone for this screen: deleted, or not visible to the signed-in user. */
function isGone(error: unknown): boolean {
  const status = errorStatus(error);
  return status === 403 || status === 404;
}

/** A document the screen cannot show means nothing in debate; rethrow the rest. */
function nullIfGone(error: unknown): null {
  if (isGone(error)) return null;
  throw error;
}

// Its own key: the hub's copy of the assembly is the account's, not the room's.
const assemblyFetch = await useReadFetch<AssemblyDto>(() => assemblyUrl.value, {
  key: computed(() => `projection-assembly-${param.value}`),
  query: viewQuery,
});

// Refused while the account was unknown: try once more as who it is.
if (!assemblyFetch.data.value && !me.loaded.value) {
  await me.refresh();
  if (!roomView.value) await assemblyFetch.refresh();
}
if (!assemblyFetch.data.value) {
  const status = errorStatus(assemblyFetch.error.value) ?? 500;
  throw createError({
    statusCode: status,
    data: status === 404 ? { messageKey: "projection.notFound" } : undefined,
    fatal: true,
  });
}

/** Stable for the whole page: the stream never depends on a refetch. */
const assemblyId = assemblyFetch.data.value.id;

const {
  data: assembly,
  stale: assemblyStale,
  failed: assemblyFailed,
} = keepLastGoodData(assemblyFetch, { isGone });
const refreshAssembly = assemblyFetch.refresh;

/**
 * The live state in order (`updatedAt`): pushed on the stream after each
 * move of the Mesa (`onState`), read on a poll, a reconnection, a change of
 * the vote on screen or when no push covered a batch.
 */
const liveFollower = followLiveState({
  apply: (state) => {
    live.value = state;
  },
});
onScopeDispose(liveFollower.dispose);
// The live state, the agenda, the turns and the headcounts depend only on
// the assembly: read together, awaited once below (NAV-5); the document
// and its amendments, which need the live state, after them.
const liveFetch = useAsyncData(
  () => `projection-live-${param.value}`,
  (_app, { signal }) =>
    read<LiveStateDto>(`${assemblyUrl.value}/live-state`, signal).then(
      (state) => liveFollower.fetched(state) ?? state,
    ),
);
const {
  data: live,
  stale: liveStale,
  failed: liveFailed,
} = keepLastGoodData(liveFetch, {
  isGone,
});
const refreshLive = liveFetch.refresh;

const agendaFetch = useAsyncData(
  () => `projection-agenda-${param.value}`,
  () => read<AgendaDto>(`${assemblyUrl.value}/agenda`),
);
const {
  data: fetchedAgenda,
  stale: agendaStale,
  failed: agendaFailed,
} = keepLastGoodData(agendaFetch, {
  isGone,
});
// An item sent without its title gets a neutral one (titleHidden).
const agenda = agendaWithTitles(fetchedAgenda, () => t("agenda.hiddenTitle"));
const refreshAgenda = agendaFetch.refresh;

// Speaking turns. A 404 (no such endpoint, or hidden) shows nothing.
const speakersFetch = useAsyncData(
  () => `projection-speakers-${param.value}`,
  () => read<SpeakersDto>(`${assemblyUrl.value}/speakers`).catch(nullIfGone),
);
const {
  data: speakersDto,
  stale: speakersStale,
  failed: speakersFailed,
} = keepLastGoodData(speakersFetch, { isGone });
const refreshSpeakers = speakersFetch.refresh;

// The Mesa's headcounts, public. A 404 shows nothing.
const headcountsFetch = useAsyncData(
  () => `projection-headcounts-${param.value}`,
  () =>
    read<HeadcountsDto>(`${assemblyUrl.value}/headcounts`).catch(nullIfGone),
);
const {
  data: headcountsDto,
  stale: headcountsStale,
  failed: headcountsFailed,
} = keepLastGoodData(headcountsFetch, { isGone });
const refreshHeadcounts = headcountsFetch.refresh;

await Promise.all([liveFetch, agendaFetch, speakersFetch, headcountsFetch]);
liveFollower.fetched(live.value ?? null);

// From the kept live state, so a failed live-state refresh does not switch
// the document fetches to "none".
const documentId = computed(() => live.value?.documentId ?? null);
const documentUrl = computed(() =>
  documentId.value
    ? `${assemblyUrl.value}/documents/${encodeURIComponent(documentId.value)}`
    : null,
);
const documentFetch = useAsyncData(
  () => `projection-document-${documentId.value ?? "none"}`,
  (_app, { signal }) =>
    documentUrl.value
      ? read<DocumentDto>(documentUrl.value, signal).catch(nullIfGone)
      : Promise.resolve(null),
);
// Reset when the Mesa moves to another document: the previous one must not
// stand in for it if its fetch fails.
const {
  data: keptDocument,
  stale: documentStale,
  failed: documentFailed,
} = keepLastGoodData(documentFetch, { isGone, resetOn: documentId });
// Nuxt seeds a new key with the previous document until the new one lands:
// only the document the Mesa has on screen is ever shown under it.
const document = onlyForKey(
  keptDocument,
  () => documentId.value,
  (value) => value.id,
);
/** The Mesa moved to a document still on its way: a skeleton meanwhile. */
const documentLoading = computed(
  () => documentId.value !== null && !document.value && !documentFailed.value,
);
const refreshDocument = documentFetch.refresh;

const amendmentsFetch = useAsyncData(
  () => `projection-amendments-${documentId.value ?? "none"}`,
  (_app, { signal }) =>
    documentUrl.value
      ? read<DocumentAmendmentsDto>(
          `${documentUrl.value}/amendments`,
          signal,
        ).catch(nullIfGone)
      : Promise.resolve(null),
);
const {
  data: amendmentsDto,
  stale: amendmentsStale,
  failed: amendmentsFailed,
} = keepLastGoodData(amendmentsFetch, { isGone, resetOn: documentId });
const refreshAmendments = amendmentsFetch.refresh;
await Promise.all([documentFetch, amendmentsFetch]);

/**
 * A live batch of the document reads only the amendments it changed when
 * it can, the whole list otherwise (partialAmendmentsRefetch), as the same
 * viewer as the list (`viewQuery`).
 */
const amendmentsLive = partialAmendmentsRefetch({
  documentId: () => documentId.value,
  current: () => {
    const dto = amendmentsDto.value;
    return dto &&
      !amendmentsFailed.value &&
      dto.amendments.every((item) => item.documentId === documentId.value)
      ? dto
      : null;
  },
  write: (dto) => {
    amendmentsDto.value = dto;
  },
  refreshAll: () => amendmentsFetch.refresh({ dedupe: "cancel" }),
  readSome: (ids) =>
    documentUrl.value
      ? api.get<PartialDocumentAmendmentsDto>(
          `${documentUrl.value}/amendments`,
          { ...viewQuery.value, ids: ids.join(",") },
        )
      : Promise.reject(new Error("No document on screen")),
  readingAll: () => amendmentsFetch.status.value === "pending",
});
watch(
  amendmentsFetch.status,
  (status) => {
    if (status === "pending") amendmentsLive.readAllStarted();
  },
  { flush: "sync" },
);

/** Some source failed its last refresh and shows its last good data. */
const stale = computed(
  () =>
    assemblyStale.value ||
    liveStale.value ||
    agendaStale.value ||
    documentStale.value ||
    amendmentsStale.value ||
    speakersStale.value ||
    headcountsStale.value,
);

/**
 * Some source failed its last refresh, whether or not it had data to keep
 * (one that never loaded is not `stale`, but it is not up to date either).
 */
const failed = computed(
  () =>
    assemblyFailed.value ||
    liveFailed.value ||
    agendaFailed.value ||
    documentFailed.value ||
    amendmentsFailed.value ||
    speakersFailed.value ||
    headcountsFailed.value,
);

// Live updates and where the Mesa has the document in debate scrolled -----------

const {
  tally,
  tallyRows,
  tallyCast,
  tallyRule,
  tallyTitle,
  onTally,
  readTally,
} = useProjectionTally({ read, assemblyUrl });

const {
  documentBox,
  documentContent,
  mesaPointer,
  followMesaScroll,
  onMesaScroll,
  onMesaPointer,
} = useProjectionMesaPosition({ read, assemblyUrl, documentId });

const { expired, connection, signInAgainPath, connectionLabel } =
  useProjectionLive({
    assemblyId,
    me,
    roomView,
    documentId,
    document,
    live,
    failed,
    sources: {
      live: {
        failed: liveFailed,
        status: liveFetch.status,
        refresh: refreshLive,
      },
      assembly: {
        failed: assemblyFailed,
        status: assemblyFetch.status,
        refresh: refreshAssembly,
      },
      agenda: {
        failed: agendaFailed,
        status: agendaFetch.status,
        refresh: refreshAgenda,
      },
      document: {
        failed: documentFailed,
        status: documentFetch.status,
        refresh: refreshDocument,
      },
      amendments: {
        failed: amendmentsFailed,
        status: amendmentsFetch.status,
        refresh: refreshAmendments,
      },
      speakers: {
        failed: speakersFailed,
        status: speakersFetch.status,
        refresh: refreshSpeakers,
      },
      headcounts: {
        failed: headcountsFailed,
        status: headcountsFetch.status,
        refresh: refreshHeadcounts,
      },
    },
    liveFollower,
    amendmentsLive,
    readTally,
    onTally,
    onMesaScroll,
    onMesaPointer,
  });
const CONNECTION_DOT = {
  live: "bg-success motion-safe:animate-pulse",
  polling: "bg-warning",
  connecting: "bg-(--ui-text-dimmed)",
  offline: "bg-error",
} as const;

// What is on screen -------------------------------------------------------------

// The app's shared clock: it ticks right after every minute boundary.
const now = useAppNow();

const {
  rows,
  currentRow,
  amendments,
  debated,
  base,
  previewBlocks,
  projectionPendingMarks,
  vote,
  message,
  recess,
  blocPurpose,
  blocEntries,
  blocIds,
  blocApproved,
  blocOptions,
  mode,
  fitsScreen,
  speakers,
} = useProjectionOnScreen({
  live,
  agenda,
  roomView,
  refreshAgenda,
  assembly,
  document,
  documentLoading,
  amendmentsDto,
  speakersDto,
});

const {
  voteSubject,
  voteAlternatives,
  voteOutcome,
  voteHeadline,
  voteAdmissionEntries,
  voteQuestion,
  voteAssentKey,
  voteCounts,
  tallySubject,
  tallyQuestion,
} = useProjectionVote({
  live,
  vote,
  amendments,
  document,
  rows,
  tally,
  alternativesText,
});

const { attendance, attendanceLine } = useProjectionAttendance({
  headcounts: headcountsDto,
  assembly,
  now,
});

const {
  agendaNav,
  amendmentsNav,
  amendmentRows,
  transacted,
  amendmentStats,
  amendmentCountsCompact,
  amendmentCountsFull,
} = useProjectionLists({ live, rows, amendments, debated, blocEntries });

// The amendment on screen, and what else must fit it ----------------------------

const { diffBox, blocBox, tallyBox, electionCounting } = useProjectionFit({
  debated,
  base,
  blocEntries,
  tally,
  tallyRows,
  tallySubject,
  tallyQuestion,
  message,
  mode,
});

// Clock, fullscreen and screen on ---------------------------------------------

const { clock, recessResumes, recessLeft, recessMinutesLeft } =
  useProjectionClock({ now, recess });

const { isFullscreen, fullscreenSupported, onFullscreenClick } =
  useProjectionDisplay();

useHead(() => ({
  title: t("projection.pageTitle", { label: assemblyLabel(assembly.value) }),
}));
</script>

<template>
  <div
    class="projection bg-default text-highlighted flex flex-col font-sans"
    :class="fitsScreen ? 'h-dvh' : 'min-h-dvh'"
  >
    <!-- An amendment or a document fits the screen (its box scrolls
         itself): the page then takes the screen's height exactly. -->
    <header
      class="border-default flex flex-wrap items-center gap-x-6 gap-y-2 border-b px-[clamp(1rem,3vw,3rem)] py-[clamp(0.5rem,1vw,1rem)]"
    >
      <img
        src="/marca/vertical-granate.svg"
        :alt="t('projection.logo')"
        class="projection-logo dark:hidden"
      />
      <img
        src="/marca/vertical-beige.svg"
        :alt="t('projection.logo')"
        class="projection-logo hidden dark:block"
      />
      <div class="min-w-0 flex-1">
        <p class="text-[clamp(1.25rem,2vw,2.25rem)] leading-tight font-bold">
          {{ assemblyLabel(assembly) }}
        </p>
        <!-- An amendment or a bloc on a narrow screen: otherwise the column
             beside it names the item. -->
        <p
          v-if="currentRow && (mode === 'amendment' || mode === 'bloc')"
          class="text-muted truncate text-[clamp(1rem,1.4vw,1.5rem)] lg:hidden"
        >
          <AgendaItemNumber :number="currentRow.number" />
          {{ currentRow.item.title }}
        </p>
      </div>
      <p
        v-if="attendanceLine"
        class="text-default flex items-center gap-2 text-[clamp(1rem,1.4vw,1.5rem)] font-medium tabular-nums"
      >
        <UIcon
          :name="
            attendance?.latest.quorum
              ? 'i-lucide-users-round'
              : 'i-lucide-user-round-x'
          "
          class="size-[1.2em] shrink-0"
          :class="attendance?.latest.quorum ? 'text-success' : 'text-error'"
          aria-hidden="true"
        />
        <!-- Trimmed to the capitals, as the clock is: both centre on the
             same line, whatever their sizes. -->
        <span class="[text-box:trim-both_cap_alphabetic]">
          {{ attendanceLine }}
        </span>
      </p>
      <div class="flex items-center">
        <!-- Fullscreen support is only known in the browser. -->
        <ClientOnly>
          <!-- The connection, a dot by the clock (the bottom bar is gone so
               the text takes its room); a warning only when it matters.
               The status is always there (its label is for screen
               readers) and takes room only with a warning. -->
          <span
            class="inline-flex items-center gap-2 text-sm has-[.text-warning]:me-3"
            role="status"
          >
            <span class="sr-only">{{ connectionLabel }}</span>
            <ULink
              v-if="expired"
              :to="signInAgainPath"
              external
              class="text-warning font-medium underline underline-offset-4"
            >
              {{ t("projection.sessionExpired") }}
            </ULink>
            <span v-else-if="stale" class="text-warning font-medium">
              {{ t("projection.stale") }}
            </span>
            <span v-else-if="failed" class="text-warning font-medium">
              {{ t("projection.loadFailed") }}
            </span>
          </span>
          <!-- The dot is sized on the clock and centred on its digits: the
               clock's box is trimmed to the capitals (lining figures), so
               items-center needs no nudge (Firefox ignores the trim and
               centres it on the line box). -->
          <span
            class="inline-flex items-center gap-[0.3em] text-[clamp(1.25rem,2vw,2.25rem)] font-semibold"
            :title="connectionLabel"
          >
            <span
              class="size-[0.33em] shrink-0 rounded-full"
              :class="CONNECTION_DOT[connection]"
              aria-hidden="true"
            />
            <span
              class="tabular-nums [text-box:trim-both_cap_alphabetic]"
              :aria-label="t('projection.clock', { time: clock })"
            >
              {{ clock }}
            </span>
          </span>
          <UButton
            v-if="fullscreenSupported"
            class="ms-3"
            color="neutral"
            variant="ghost"
            size="lg"
            :icon="isFullscreen ? 'i-lucide-minimize' : 'i-lucide-maximize'"
            :aria-label="
              isFullscreen
                ? t('projection.exitFullscreen')
                : t('projection.fullscreen')
            "
            @click="onFullscreenClick"
          />
        </ClientOnly>
      </div>
    </header>

    <!-- Fitted to the screen, the content starts closer to the header:
         the document's text or PDF takes that room. -->
    <main
      class="flex flex-1 flex-col gap-[clamp(1rem,2vw,2rem)] px-[clamp(1rem,3vw,3rem)] pb-[clamp(1rem,2vw,2rem)] text-[clamp(1.125rem,1.5vw,2rem)]"
      :class="
        fitsScreen
          ? 'min-h-0 pt-[clamp(0.5rem,1vw,1rem)]'
          : 'pt-[clamp(1rem,2vw,2rem)]'
      "
    >
      <!-- A secret vote being counted: what is voted, its question, and
           the count growing ballot by ballot or a line saying the result
           comes at the end. It fits the screen (layoutTally): nobody
           scrolls a projector. -->
      <section
        v-if="tally && mode !== 'recess'"
        ref="tallyBox"
        role="status"
        aria-live="polite"
        class="border-primary/50 bg-primary/5 min-h-0 overflow-hidden rounded-2xl border-4 px-[clamp(1rem,2.5vw,2.5rem)] py-[clamp(0.75rem,2vw,2rem)]"
      >
        <p
          class="projection-tally-title text-toned flex items-center gap-2 font-medium"
        >
          <span
            class="bg-error size-[0.6em] rounded-full motion-safe:animate-pulse"
            aria-hidden="true"
          />
          {{ tallyTitle }}
        </p>
        <p
          v-if="tallySubject"
          class="projection-tally-subject text-highlighted mt-1 leading-tight font-extrabold tracking-tight"
        >
          {{ tallySubject }}
        </p>
        <p
          v-if="tallyQuestion"
          class="projection-tally-question text-highlighted mt-1 leading-snug font-semibold whitespace-pre-line"
        >
          {{ tallyQuestion }}
        </p>
        <dl
          v-if="tally.counts"
          class="mt-[clamp(0.5rem,1vw,1rem)] grid grid-cols-2 gap-x-[clamp(1rem,3vw,3rem)] gap-y-[clamp(0.5rem,1vw,1rem)] lg:grid-cols-4"
        >
          <div
            v-for="row in tallyRows"
            :key="`${row.key}:${row.option}`"
            class="min-w-0"
          >
            <!-- An election's candidate reads as in its result (VoteElection
                 lg): the name is what the room follows; it wraps, never
                 cut, since two may differ only at the end (E-121). -->
            <dt
              :class="
                row.key === 'candidate'
                  ? 'projection-tally-name text-highlighted leading-tight font-semibold break-words'
                  : 'projection-tally-label text-toned leading-tight break-words'
              "
            >
              {{
                row.key === "candidate"
                  ? row.name ||
                    t("session.election.candidate", {
                      n: (row.option ?? 0) + 1,
                    })
                  : row.key === "option"
                    ? alternativesText.optionName(row.option ?? 0)
                    : t(`projection.vote.${row.key}`)
              }}
            </dt>
            <dd
              class="projection-tally-count leading-tight font-extrabold tabular-nums"
            >
              <CommonTabularDigits :text="String(row.count)" />
            </dd>
            <div
              class="bg-elevated h-[clamp(0.4rem,0.6vw,0.75rem)] overflow-hidden rounded-full"
              aria-hidden="true"
            >
              <div
                class="h-full rounded-full transition-[width] duration-300"
                :class="
                  row.key === 'inFavor'
                    ? 'bg-success'
                    : row.key === 'against'
                      ? 'bg-error'
                      : row.key === 'option' || row.key === 'candidate'
                        ? 'bg-primary'
                        : 'bg-(--ui-text-dimmed)'
                "
                :style="{ width: `${row.share * 100}%` }"
              />
            </div>
          </div>
        </dl>
        <p
          v-if="tally.counts"
          class="projection-tally-line text-default mt-[clamp(0.5rem,1vw,1rem)] tabular-nums"
        >
          {{
            tally.present !== null
              ? t("projection.tally.castOf", {
                  count: tallyCast,
                  present: tally.present,
                })
              : t("projection.tally.cast", { count: tallyCast }, tallyCast)
          }}
          · {{ tallyRule }}
        </p>
        <p
          v-else
          class="projection-tally-reveal text-default mt-[clamp(0.5rem,1vw,1rem)] font-medium"
        >
          {{ t("projection.tally.revealAtEnd") }}
          · {{ tallyRule }}
        </p>
      </section>

      <section
        v-else-if="vote && mode !== 'recess'"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        class="rounded-2xl border-4 px-[clamp(1rem,2.5vw,2.5rem)] py-[clamp(0.75rem,2vw,2rem)]"
        :class="
          voteOutcome?.positive
            ? 'border-success bg-success/10'
            : 'border-error bg-error/10'
        "
      >
        <!-- Secondary text on the result's tint is toned: muted drops under
             4.5:1 on it in light mode (ACC-5). -->
        <p class="text-toned text-[clamp(1rem,1.4vw,1.5rem)] font-medium">
          {{ voteSubject }}
        </p>
        <p
          v-if="voteQuestion"
          class="text-highlighted mt-1 text-[clamp(1.125rem,1.8vw,2rem)] leading-snug font-semibold whitespace-pre-line"
        >
          {{ voteQuestion }}
        </p>
        <p
          :class="[
            vote.election
              ? 'text-[clamp(1.75rem,3.5vw,3.75rem)] leading-tight font-bold'
              : 'text-[clamp(2.25rem,5vw,5.5rem)] leading-none font-extrabold tracking-tight uppercase',
            voteOutcome?.positive ? OUTCOME_TEXT.success : OUTCOME_TEXT.error,
          ]"
        >
          {{ voteHeadline }}
        </p>
        <!-- The winner kept undecided, voted next against the original. -->
        <p
          v-if="voteAlternatives && vote.winnerOutcome === 'keep'"
          class="mt-[clamp(0.25rem,0.6vw,0.6rem)] text-[clamp(1.25rem,2vw,2.25rem)] leading-tight font-semibold"
        >
          {{ t("projection.vote.keepNote") }}
        </p>
        <!-- A vote on admission: the proposal's chips stay under it, each
             saying what was decided (user's decision of 2026-11-21). -->
        <ul
          v-if="voteAdmissionEntries.length > 0"
          class="mt-[clamp(0.5rem,1vw,1rem)] flex flex-wrap gap-[clamp(0.5rem,0.8vw,0.75rem)]"
          :aria-label="voteSubject"
        >
          <li
            v-for="entry in voteAdmissionEntries"
            :key="entry.id"
            class="border-default bg-default/60 flex flex-col rounded-xl border-2 px-[clamp(0.75rem,1vw,1rem)] py-[clamp(0.25rem,0.5vw,0.5rem)]"
          >
            <!-- One not admitted dims its large code only: dimmed, the
                 line under it would drop under 4.5:1 (ACC-5). -->
            <span
              class="text-[clamp(1.5rem,2.4vw,2.75rem)] leading-none font-extrabold tabular-nums"
              :class="entry.outcome === 'notAdmitted' ? 'opacity-60' : ''"
            >
              {{ entry.code }}
            </span>
            <span
              class="text-toned text-[clamp(0.875rem,1.1vw,1.25rem)] font-semibold"
            >
              {{
                [
                  entry.author?.acronym,
                  entry.outcome === "admitted"
                    ? t("projection.proposal.admitted")
                    : entry.outcome === "notAdmitted"
                      ? t("projection.proposal.notAdmitted")
                      : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              }}
            </span>
          </li>
        </ul>
        <!-- An election: each candidate's votes, then blank and invalid; by
             assent (a single venue) its assent line below instead (user's
             decision of 2026-12-09). -->
        <div
          v-if="vote.election && !voteAssentKey"
          class="mt-[clamp(0.5rem,1vw,1rem)] space-y-[clamp(0.5rem,1vw,1rem)]"
        >
          <VoteElection :election="vote.election" size="lg" />
          <dl class="flex flex-wrap gap-x-[clamp(1.5rem,3vw,3rem)] gap-y-2">
            <div v-for="count in voteCounts" :key="count.key">
              <dt class="text-toned text-[clamp(0.875rem,1.2vw,1.375rem)]">
                {{ t(`projection.vote.${count.key}`) }}
              </dt>
              <dd
                class="text-[clamp(1.25rem,2.5vw,2.75rem)] leading-tight font-bold tabular-nums"
              >
                {{ count.value }}
              </dd>
            </div>
          </dl>
        </div>
        <dl
          v-else-if="voteAlternatives"
          class="mt-[clamp(0.5rem,1vw,1rem)] flex flex-wrap gap-x-[clamp(1.5rem,3vw,3rem)] gap-y-2"
        >
          <!-- Alternatives: each option's codes and votes. -->
          <div
            v-for="option in voteAlternatives"
            :key="option.name"
            class="rounded-xl px-[0.5em]"
            :class="option.won ? 'bg-success/15' : ''"
          >
            <dt class="text-toned text-[clamp(0.875rem,1.2vw,1.375rem)]">
              {{ option.name }} · {{ option.codes }}
            </dt>
            <dd
              class="text-[clamp(1.75rem,3.5vw,3.75rem)] leading-tight font-bold tabular-nums"
            >
              {{ option.count }}
            </dd>
          </div>
          <div
            v-for="count in voteCounts.filter(
              (row) => row.key !== 'inFavor' && row.key !== 'against',
            )"
            :key="count.key"
          >
            <dt class="text-toned text-[clamp(0.875rem,1.2vw,1.375rem)]">
              {{ t(`projection.vote.${count.key}`) }}
            </dt>
            <dd
              class="text-[clamp(1.75rem,3.5vw,3.75rem)] leading-tight font-bold tabular-nums"
            >
              {{ count.value }}
            </dd>
          </div>
        </dl>
        <p
          v-else-if="voteAssentKey"
          class="mt-[clamp(0.5rem,1vw,1rem)] text-[clamp(1.25rem,2vw,2.25rem)] leading-tight font-semibold"
        >
          {{ t(voteAssentKey) }}
        </p>
        <dl
          v-else
          class="mt-[clamp(0.5rem,1vw,1rem)] flex flex-wrap gap-x-[clamp(1.5rem,3vw,3rem)] gap-y-2"
        >
          <div v-for="count in voteCounts" :key="count.key">
            <dt class="text-toned text-[clamp(0.875rem,1.2vw,1.375rem)]">
              {{ t(`projection.vote.${count.key}`) }}
            </dt>
            <dd
              class="text-[clamp(1.75rem,3.5vw,3.75rem)] leading-tight font-bold tabular-nums"
            >
              {{ count.value }}
            </dd>
          </div>
          <div>
            <dt class="text-toned text-[clamp(0.875rem,1.2vw,1.375rem)]">
              {{ t("projection.vote.majority") }}
            </dt>
            <dd
              class="text-[clamp(1.25rem,2vw,2.25rem)] leading-tight font-semibold"
            >
              {{ t(`session.enums.majority.${vote.majority}`) }}
            </dd>
          </div>
        </dl>
        <!-- A registered vote: what each delegation voted (RFAG art. 32). -->
        <VoteBallots
          v-if="vote.ballots && vote.ballots.length > 0"
          :vote="vote"
          size="lg"
          class="mt-[clamp(0.5rem,1vw,1rem)] text-[clamp(1rem,1.4vw,1.5rem)]"
        />
      </section>

      <section
        v-if="message"
        aria-live="polite"
        class="border-secondary bg-secondary/10 rounded-2xl border-l-8 px-[clamp(1rem,2vw,2rem)] py-[clamp(0.75rem,1.5vw,1.5rem)]"
      >
        <p
          class="text-[clamp(1.25rem,2.2vw,2.75rem)] font-semibold whitespace-pre-line"
        >
          {{ message }}
        </p>
      </section>

      <!-- A recess takes the whole screen: when the session resumes. -->
      <section
        v-if="mode === 'recess' && recess"
        class="flex flex-1 flex-col items-center justify-center gap-[clamp(0.75rem,1.5vw,1.5rem)] text-center"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <UIcon
          name="i-lucide-coffee"
          class="text-primary size-[clamp(3rem,6vw,6rem)]"
          aria-hidden="true"
        />
        <h1
          class="text-[clamp(3rem,7vw,7.5rem)] leading-none font-extrabold tracking-tight"
        >
          {{ t("projection.recess.title") }}
        </h1>
        <p
          v-if="recessResumes"
          class="text-[clamp(1.5rem,3vw,3.25rem)] leading-tight font-semibold tabular-nums"
        >
          {{ t("projection.recess.resumesAt", { time: recessResumes }) }}
        </p>
        <p
          v-if="recessLeft"
          class="text-muted text-[clamp(1.25rem,2vw,2.25rem)] tabular-nums"
        >
          <i18n-t
            v-if="recessMinutesLeft !== null"
            keypath="projection.recess.minutesLeft"
            :plural="recessMinutesLeft"
            tag="span"
            scope="global"
          >
            <template #count>
              <CommonTabularDigits :text="String(recessMinutesLeft)" />
            </template>
          </i18n-t>
          <template v-else>{{ recessLeft }}</template>
        </p>
      </section>

      <template v-else-if="electionCounting">
        <!-- An election being counted takes the screen alone: no document,
             amendment nor agenda beside its count (E-122). -->
      </template>

      <section
        v-else-if="(mode === 'amendment' && debated) || mode === 'bloc'"
        class="grid min-h-0 flex-1 gap-[clamp(1rem,2.5vw,2.5rem)] lg:grid-cols-[minmax(0,1fr)_clamp(15rem,21vw,26rem)]"
      >
        <!-- An amendment, or a bloc of them, takes most of the screen; beside
             it, a narrow column names the agenda item, counts and lists the
             document's amendments: the one on screen highlighted, or those
             of the bloc marked (user's decisions of 2026-11-20). -->
        <div
          v-if="mode === 'amendment' && debated"
          class="flex min-h-0 flex-col gap-[clamp(0.75rem,1.5vw,1.5rem)]"
          aria-live="polite"
        >
          <!-- One line: the code, and beside it what it transacts over who
               presents it, within the title's height, so the text keeps
               the screen (user's decision of 2026-11-20); a block too wide
               wraps below. -->
          <div
            class="flex flex-wrap items-center gap-x-[clamp(1.75rem,3.5vw,4rem)] gap-y-2"
          >
            <h1
              id="projection-amendment-title"
              class="text-[clamp(2.25rem,4.5vw,5rem)] leading-none font-extrabold tracking-tight"
            >
              {{ t("projection.amendment", { code: debated.code ?? "" }) }}
            </h1>
            <div class="flex min-w-0 flex-col gap-1">
              <p
                v-if="transacted"
                class="text-default text-[clamp(1.25rem,2vw,2rem)] leading-tight font-semibold"
              >
                {{ transacted }}
              </p>
              <div class="flex flex-wrap items-center gap-2">
                <CommonMemberBadge
                  v-for="author in debated.authors"
                  :key="author.id"
                  :member="author"
                  size="xl"
                  :tooltip="false"
                  show-name
                />
                <CommonStatusBadge
                  v-if="debated.status !== 'submitted'"
                  kind="amendment"
                  :value="debated.status"
                  size="xl"
                  variant="solid"
                />
              </div>
            </div>
          </div>
          <!-- Only the blocks it changes: context would push the change off
               the screen (see "The amendment on screen"). -->
          <!-- Focusable: a keyboard reads what does not fit (the room never
               scrolls it; the page brings the change into view). -->
          <!-- A global replacement: one line says it, then its first
               paragraphs and how many occurrences are left. -->
          <AmendmentGlobalReplace
            v-slot="{ ops: shownOps }"
            :amendment="debated"
            :base="base"
            :limit="GLOBAL_REPLACE_ROOM_BLOCKS"
            text-class="text-[clamp(1.25rem,2vw,2rem)] leading-tight"
            class="min-h-0 flex-1"
          >
            <div
              ref="diffBox"
              role="region"
              tabindex="0"
              aria-labelledby="projection-amendment-title"
              class="projection-text projection-scroll border-default focus-visible:outline-primary min-h-0 flex-1 overflow-y-auto rounded-2xl border p-[clamp(1rem,2.5vw,2.5rem)] focus-visible:outline-2"
            >
              <ContentAmendmentDiff
                :id="debated.id"
                :base="base"
                :ops="shownOps"
                :context="0"
              />
            </div>
          </AmendmentGlobalReplace>
        </div>
        <div
          v-else
          class="flex min-h-0 flex-col gap-[clamp(0.75rem,1.5vw,1.5rem)]"
          aria-live="polite"
        >
          <!-- A bloc: the codes, large, each with its main author (and what a
               transactional transacts); each turns green as it is approved. -->
          <div class="flex flex-wrap items-end gap-x-6 gap-y-2">
            <div class="min-w-0">
              <h1
                id="projection-bloc-title"
                class="text-[clamp(2.25rem,4.5vw,5rem)] leading-none font-extrabold tracking-tight"
              >
                {{
                  blocOptions
                    ? t("amendment.vote.alternatives.title")
                    : blocPurpose
                      ? t(`projection.proposal.title.${blocPurpose}`)
                      : t("projection.bloc.title")
                }}
              </h1>
            </div>
            <!-- A proposal on admission: what they are, no count (they are
                 decided together). -->
            <p
              v-if="blocPurpose"
              class="text-default pb-1 text-[clamp(1.25rem,2vw,2rem)] font-semibold"
            >
              {{ t("projection.proposal.late") }}
            </p>
            <p
              v-else-if="!blocOptions"
              class="text-default pb-1 text-[clamp(1.25rem,2vw,2rem)] font-semibold tabular-nums"
            >
              {{
                t("projection.bloc.progress", {
                  approved: blocApproved,
                  total: blocEntries.length,
                })
              }}
            </p>
          </div>
          <!-- Every chip fits: they shrink together (blocBox, fitDiff) down
               to a readable floor, and only past it does the list scroll. -->
          <!-- Alternatives: one column per option, its chips inside. -->
          <div
            v-if="blocOptions"
            ref="blocBox"
            class="projection-bloc projection-scroll grid min-h-0 flex-1 grid-cols-2 content-start gap-[1.25em] overflow-y-auto"
            aria-labelledby="projection-bloc-title"
          >
            <section
              v-for="(option, index) in blocOptions"
              :key="index"
              class="border-primary/40 bg-primary/5 flex flex-col gap-[0.75em] rounded-3xl border-4 p-[1em]"
            >
              <h2 class="text-[2.2em] leading-none font-extrabold">
                {{ alternativesText.optionName(index) }}
              </h2>
              <ul class="flex flex-wrap content-start gap-[0.75em]">
                <li
                  v-for="entry in option"
                  :key="entry.id"
                  class="border-default bg-elevated/40 flex min-w-[6em] flex-col gap-[0.25em] rounded-2xl border-4 px-[1em] py-[0.5em]"
                >
                  <span
                    class="text-[2.4em] leading-none font-extrabold tabular-nums"
                  >
                    {{ entry.code }}
                  </span>
                  <span
                    v-if="entry.author"
                    class="text-toned text-[1.05em] leading-tight font-semibold"
                  >
                    {{ entry.author.acronym }}
                  </span>
                  <span
                    v-if="entry.transacts.length > 0"
                    class="text-default flex items-center gap-[0.3em] text-[0.95em] leading-tight font-semibold"
                  >
                    <UIcon
                      name="i-lucide-git-merge"
                      class="size-[1em] shrink-0"
                      aria-hidden="true"
                    />
                    <span class="sr-only">{{
                      t("projection.bloc.transacts")
                    }}</span>
                    {{ entry.transacts.join(" · ") }}
                  </span>
                </li>
              </ul>
            </section>
          </div>
          <ul
            v-else
            ref="blocBox"
            class="projection-bloc projection-scroll flex min-h-0 flex-1 flex-wrap content-start gap-[0.75em] overflow-y-auto"
            aria-labelledby="projection-bloc-title"
          >
            <li
              v-for="entry in blocEntries"
              :key="entry.id"
              class="flex min-w-[6em] flex-col gap-[0.25em] rounded-2xl border-4 px-[1em] py-[0.5em] transition-colors duration-300"
              :class="
                entry.outcome === 'approved' || entry.outcome === 'admitted'
                  ? 'border-success bg-success/10'
                  : entry.settled
                    ? 'border-default'
                    : 'border-default bg-elevated/40'
              "
            >
              <!-- A settled one dims its large code only: dimmed, the lines
                   under it would drop under 4.5:1 (ACC-5). -->
              <span
                class="flex items-center gap-[0.3em] text-[2.4em] leading-none font-extrabold tabular-nums"
                :class="
                  entry.settled &&
                  entry.outcome !== 'approved' &&
                  entry.outcome !== 'admitted'
                    ? 'opacity-60'
                    : ''
                "
              >
                <UIcon
                  v-if="
                    entry.outcome === 'approved' || entry.outcome === 'admitted'
                  "
                  name="i-lucide-check"
                  class="text-success size-[0.8em] shrink-0"
                  aria-hidden="true"
                />
                {{ entry.code }}
              </span>
              <span
                v-if="entry.author"
                class="text-toned text-[1.05em] leading-tight font-semibold"
              >
                {{ entry.author.acronym }}
              </span>
              <!-- A transactional says which ones it transacts. -->
              <span
                v-if="entry.transacts.length > 0"
                class="text-default flex items-center gap-[0.3em] text-[0.95em] leading-tight font-semibold"
              >
                <UIcon
                  name="i-lucide-git-merge"
                  class="size-[1em] shrink-0"
                  aria-hidden="true"
                />
                <span class="sr-only">{{
                  t("projection.bloc.transacts")
                }}</span>
                {{ entry.transacts.join(" · ") }}
              </span>
              <span
                v-if="
                  entry.outcome === 'approved' || entry.outcome === 'admitted'
                "
                class="text-[0.85em] font-bold uppercase"
                :class="OUTCOME_TEXT.success"
              >
                {{
                  entry.outcome === "admitted"
                    ? t("projection.proposal.admitted")
                    : t("projection.bloc.approved")
                }}
              </span>
              <span
                v-else-if="entry.outcome === 'notAdmitted'"
                class="text-default text-[0.85em] font-bold uppercase"
              >
                {{ t("projection.proposal.notAdmitted") }}
              </span>
            </li>
          </ul>
        </div>
        <aside
          :aria-label="t('projection.amendments')"
          class="hidden min-h-0 flex-col gap-[clamp(0.5rem,1vw,1rem)] lg:flex"
        >
          <div class="space-y-1 px-4">
            <p
              v-if="currentRow"
              class="text-highlighted text-[clamp(1.125rem,1.6vw,1.75rem)] leading-tight font-bold"
            >
              <AgendaItemNumber :number="currentRow.number" />
              {{ currentRow.item.title }}
            </p>
            <p
              v-if="amendmentStats.total > 0"
              class="text-default text-[clamp(1rem,1.3vw,1.5rem)] tabular-nums"
            >
              {{ amendmentCountsCompact }}
            </p>
          </div>
          <nav
            ref="amendmentsNav"
            :aria-label="t('projection.amendments')"
            class="projection-scroll min-h-0 flex-1 overflow-y-auto"
          >
            <SessionProjectionAmendments
              :rows="amendmentRows"
              :marked="mode === 'bloc' ? blocIds : undefined"
            />
          </nav>
        </aside>
      </section>

      <section
        v-else-if="mode === 'document' && documentLoading"
        class="grid min-h-0 flex-1 gap-[clamp(1rem,3vw,3rem)] lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
      >
        <!-- The document the Mesa just put on screen, on its way. -->
        <div
          class="projection-document border-default min-h-0 flex-1 overflow-hidden rounded-2xl border p-[clamp(1rem,2.5vw,2.5rem)]"
        >
          <CommonDocumentSkeleton :paragraphs="4" />
        </div>
        <nav
          :aria-label="t('projection.agenda')"
          class="projection-scroll hidden min-h-0 overflow-y-auto lg:block"
        >
          <SessionProjectionAgenda
            :rows="rows"
            :current-id="live?.agendaItemId ?? null"
            size="compact"
          />
        </nav>
      </section>

      <section
        v-else-if="mode === 'document' && document"
        class="grid min-h-0 flex-1 gap-[clamp(1rem,3vw,3rem)] lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
      >
        <!-- Tracks of minmax(0, …): no text (a long address in a
             footnote) widens its column past the screen (2026-11-21). -->
        <div class="flex min-h-0 min-w-0 flex-col">
          <!-- What changes is announced; the text below is not. Always
               there (a live region added with its content may go unread),
               it takes room under it only when a line shows: otherwise
               the text or the PDF starts at the top. -->
          <div
            class="flex flex-col gap-[clamp(0.5rem,1vw,1rem)] has-[p]:mb-[clamp(0.75rem,1.5vw,1.5rem)]"
            aria-live="polite"
          >
            <!-- The agenda beside it already names the document: its title
                 stays for screen readers, and the text takes the room. -->
            <h1 id="projection-document-title" class="sr-only">
              {{ document.title }}
            </h1>
            <p v-if="live?.amendmentId && !debated" class="text-muted">
              {{ t("projection.amendmentHidden") }}
            </p>
            <p
              v-if="document.amendable && amendmentStats.total > 0"
              class="text-default text-[clamp(1.125rem,1.6vw,1.75rem)] tabular-nums"
            >
              {{ amendmentCountsFull }}
            </p>
            <p
              v-if="document.finalVote"
              class="text-[clamp(1.125rem,1.8vw,2rem)] font-bold"
              :class="
                document.finalVote.result === 'approved'
                  ? OUTCOME_TEXT.success
                  : OUTCOME_TEXT.error
              "
            >
              {{
                document.finalVote.result !== "approved"
                  ? t("projection.finalRejected")
                  : document.pendingConciliation > 0
                    ? t("projection.finalApprovedPending")
                    : t("projection.finalApproved")
              }}
            </p>
          </div>
          <!-- The document itself, filling what is left: its PDF drawn page
               by page, its text otherwise. It follows where the Mesa has it
               scrolled in the console (followMesaScroll); a new document
               starts at the top (keyed). -->
          <template v-if="document.format === 'file'">
            <div
              v-if="document.fileUrl"
              :key="document.id"
              ref="documentBox"
              class="projection-scroll border-default bg-elevated min-h-0 flex-1 overflow-y-auto rounded-2xl border p-[clamp(0.25rem,0.5vw,0.5rem)]"
            >
              <div ref="documentContent" class="relative">
                <DocumentPdfPages
                  :url="document.fileUrl"
                  :title="document.title"
                  :text-layer="false"
                  :file-link="false"
                  @ready="followMesaScroll"
                />
                <SessionPointerLayer
                  :state="mesaPointer"
                  :scope="documentContent"
                />
              </div>
            </div>
            <p v-else class="text-muted">
              {{ t("projection.pdfPending") }}
            </p>
          </template>
          <div
            v-else-if="previewBlocks.length > 0"
            :key="document.id"
            ref="documentBox"
            role="region"
            tabindex="0"
            :aria-label="
              t('projection.documentText', { title: document.title })
            "
            class="projection-document projection-scroll border-default focus-visible:outline-primary min-h-0 flex-1 overflow-y-auto rounded-2xl border p-[clamp(1rem,2.5vw,2.5rem)] focus-visible:outline-2"
          >
            <div ref="documentContent" class="relative">
              <ContentView
                :blocks="previewBlocks"
                :pending="projectionPendingMarks"
                @redrawn="followMesaScroll"
              />
              <SessionPointerLayer
                :state="mesaPointer"
                :scope="documentContent"
              />
            </div>
          </div>
        </div>
        <nav
          ref="agendaNav"
          :aria-label="t('projection.agenda')"
          class="projection-scroll hidden min-h-0 min-w-0 overflow-y-auto lg:block"
        >
          <SessionProjectionAgenda
            :rows="rows"
            :current-id="live?.agendaItemId ?? null"
            size="compact"
          />
        </nav>
      </section>

      <section
        v-else
        class="flex min-h-0 flex-1 flex-col gap-[clamp(1rem,2vw,2rem)]"
      >
        <h1 class="text-[clamp(2rem,4vw,4.5rem)] leading-tight font-extrabold">
          {{ t("projection.agenda") }}
        </h1>
        <!-- An agenda that never loaded is not an empty agenda -->
        <p v-if="rows.length === 0" class="text-muted">
          {{ agenda ? t("projection.agendaEmpty") : t("agenda.loadError") }}
        </p>
        <nav
          v-else
          ref="agendaNav"
          :aria-label="t('projection.agenda')"
          class="projection-scroll min-h-0 flex-1 overflow-y-auto"
        >
          <!-- Its own box at the screen's height, the item in debate in the
               middle: a long agenda never runs off the screen. -->
          <SessionProjectionAgenda
            :rows="rows"
            :current-id="live?.agendaItemId ?? null"
          />
        </nav>
      </section>
      <!--
        Nobody scrolls a projector: the band sticks to the bottom of the
        screen when a long agenda overflows it (an amendment's diff fits in
        its own box above it). The opaque wrapper hides the text scrolling
        behind the translucent band. Nobody speaking nor waiting leaves it
        out, and so does a count on screen (nobody speaks while the Mesa
        counts, and the count needs the room, E-122): the document, the
        agenda or the count take that room.
      -->
      <div
        v-if="
          mode !== 'recess' &&
          !tally &&
          speakers &&
          (speakers.current || speakers.next.length > 0)
        "
        class="bg-default sticky bottom-0 z-10 mt-auto pt-2 pb-[clamp(0.25rem,0.5vw,0.5rem)]"
      >
        <LiveViewSpeakers
          :speakers="speakers"
          size="projection"
          heading-id="projection-speakers-title"
        />
      </div>
    </main>
  </div>
</template>

<style scoped>
/*
 * --projection-fit shrinks the text until the amendment fits its box
 * (fitDiff), never below the readable floor; past it, the box scrolls to
 * the first change.
 */
/*
 * A bloc's chips are sized in em on this: every chip shrinks together
 * until they all fit (layoutBloc), never below a readable floor.
 */
.projection-bloc {
  font-size: max(
    0.75rem,
    calc(clamp(1rem, 1.6vw, 1.875rem) * var(--projection-fit, 1))
  );
}

/*
 * A count on screen: each size shrinks with --projection-fit (layoutTally)
 * until the whole count fits, never below a floor the back of the room
 * still reads: no label under 18 px (a candidate's name, «En blanco»,
 * «A favor»…: toned, not smaller, says what is secondary), no count under 28.
 */
.projection-tally-title {
  font-size: max(
    1rem,
    calc(clamp(1rem, 1.4vw, 1.5rem) * var(--projection-fit, 1))
  );
}

.projection-tally-subject {
  font-size: max(
    1.25rem,
    calc(clamp(1.5rem, 3vw, 3.25rem) * var(--projection-fit, 1))
  );
}

.projection-tally-question {
  font-size: max(
    1.125rem,
    calc(clamp(1.25rem, 2.4vw, 2.75rem) * var(--projection-fit, 1))
  );
}

.projection-tally-label,
.projection-tally-name {
  font-size: max(
    1.125rem,
    calc(clamp(1.25rem, 2vw, 2.25rem) * var(--projection-fit, 1))
  );
}

.projection-tally-count {
  font-size: max(
    1.75rem,
    calc(clamp(2.25rem, 4.5vw, 4.75rem) * var(--projection-fit, 1))
  );
}

.projection-tally-line {
  font-size: max(
    1rem,
    calc(clamp(1rem, 1.6vw, 1.75rem) * var(--projection-fit, 1))
  );
}

.projection-tally-reveal {
  font-size: max(
    1.125rem,
    calc(clamp(1.125rem, 1.8vw, 2rem) * var(--projection-fit, 1))
  );
}

.projection-text {
  --cx-text-size: max(
    1.375rem,
    calc(clamp(1.375rem, 2.3vw, 3rem) * var(--projection-fit, 1))
  );
  --cx-leading: 1.55;
}

/* The page or the Mesa scrolls these boxes: a scrollbar on the projector is noise. */
.projection-scroll {
  scrollbar-width: none;
}

.projection-scroll::-webkit-scrollbar {
  display: none;
}

/*
 * The vertical logo, as tall as the two lines beside it; its drawing keeps
 * a margin inside the square, which the negative margins give back.
 */
.projection-logo {
  /* The vertical logos are trimmed to their drawing: about two lines of
     the assembly's label, so the header takes no more than its text. */
  height: clamp(2.5rem, 4vw, 4.25rem);
  width: auto;
}

/* A whole document never fits: one readable size, and the box scrolls. */
.projection-document {
  --cx-text-size: clamp(1.125rem, 1.6vw, 2rem);
  --cx-leading: 1.55;
}

/* Headings a step over the text, by level (main.css, `data-cx-level`). */
.projection-text,
.projection-document {
  --cx-heading-1-size: 1.3em;
  --cx-heading-2-size: 1.15em;
  --cx-heading-3-size: 1.15em;
}

.projection-text :deep(.rich-text p + p),
.projection-text :deep(.rich-text > * + *) {
  margin-top: 0.9em;
}

.projection-text :deep(.cx-ins),
.projection-text :deep(.cx-del) {
  padding-inline: 0.08em;
}

/*
 * The strong marks of the marks mode (.diff-marks in main.css) whatever the
 * diff mode of the laptop that projects: the room reads them from afar.
 * Colour mode keeps its tints on top of them.
 */
.projection-text :deep(.cx-ins) {
  font-weight: 700;
  text-decoration-thickness: 0.1em;
}

.projection-text :deep(.cx-del) {
  text-decoration-thickness: 0.1em;
}

.projection-text :deep(.cx-block-inserted),
.projection-text :deep(.cx-block-deleted) {
  border-inline-start-width: 4px;
}

/* The note of a format change reads with the text, not at UI size. */
.projection-text :deep(.cx-fmt-label) {
  font-size: 0.7em;
}
</style>
