import type { Ref } from "vue";
import type {
  DocumentDto,
  LiveEventDto,
  LivePointerDto,
  LiveScrollDto,
  LiveStateDto,
  LiveTallyDto,
} from "~~/shared/types/api";
import type { PartialAmendmentsRefetch } from "~/composables/amendment/partialAmendments";
import { affectsDocumentDto } from "~/composables/assembly/-liveFilters";
import {
  useRetryFailed,
  type RetryableSource,
} from "~/composables/fetch/lastGoodData";
import type { LiveStateFollower } from "~/composables/live/-liveState";
import { useAssemblyLive } from "~/composables/live/useAssemblyLive";
import { sessionConnectionState } from "~/composables/session/sessionModel";
import {
  affectsAgenda,
  affectsLiveVote,
  affectsSpeakers,
} from "~/components/live-view/-model";
import { affectsHeadcounts } from "~/components/live-view/-attendance";

/** The projection's sources, each read again on its own. */
export interface ProjectionSources {
  live: RetryableSource;
  assembly: RetryableSource;
  agenda: RetryableSource;
  document: RetryableSource;
  amendments: RetryableSource;
  speakers: RetryableSource;
  headcounts: RetryableSource;
}

/**
 * The projection's live updates: the stream of the assembly, what each
 * batch reads again, the retries of a source whose refresh failed, and the
 * state of the connection the footer shows.
 *
 * Nobody watches the projector to reload it: every source keeps its last
 * good data (the page's keepLastGoodData) and is retried on its own until
 * it loads again, and the stream stays keyed on the assembly id,
 * reconnecting and polling until the server is back.
 */
export function useProjectionLive(options: {
  /** Stable for the whole page: the stream never depends on a refetch. */
  assemblyId: string;
  me: { loaded: Readonly<Ref<boolean>>; refresh: () => Promise<unknown> };
  /** Whether the page reads as the room (the page's `roomView`). */
  roomView: Readonly<Ref<boolean>>;
  documentId: Readonly<Ref<string | null>>;
  document: Readonly<Ref<DocumentDto | null | undefined>>;
  live: Readonly<Ref<LiveStateDto | null | undefined>>;
  /** Some source failed its last refresh. */
  failed: Readonly<Ref<boolean>>;
  sources: ProjectionSources;
  liveFollower: LiveStateFollower;
  amendmentsLive: PartialAmendmentsRefetch;
  readTally: () => Promise<void>;
  onTally: (dto: LiveTallyDto) => void;
  onMesaScroll: (scroll: LiveScrollDto) => void;
  onMesaPointer: (pointer: LivePointerDto) => void;
}) {
  const {
    assemblyId,
    me,
    roomView,
    documentId,
    document,
    live,
    failed,
    sources,
    liveFollower,
    amendmentsLive,
    readTally,
  } = options;
  const { t } = useI18n();
  const route = useRoute();
  const localePath = useLocalePath();

  /** When everything was last refreshed successfully. */
  const lastUpdate = ref<Date | null>(null);

  function onLive(events: LiveEventDto[]): void {
    const refreshes: Promise<unknown>[] = [];
    const poll = events.some((event) => event.type === "poll");
    const current = documentId.value;
    const touches = (types: string[]) =>
      events.some((event) => types.includes(event.entityType));
    // The amendments follow every event of the document, some of them read
    // alone when only those changed (amendmentsLive); the document itself
    // only what may change it, not each vote or answer (affectsDocumentDto).
    const changesDocument =
      current !== null &&
      affectsDocumentDto(events, current, document.value?.finalVote?.id);

    // Still unknown after the page opened (/api/me failed): every event or
    // poll tries again, and the sources follow once it loads (roomView).
    if (!me.loaded.value) void me.refresh();
    // The vote on screen may change without the live state moving (its
    // unanimity): its own event reads the live state again. A move of the
    // Mesa came pushed (`onState`) unless no push covered it.
    if (
      poll ||
      (touches(["live"]) && !statePushed()) ||
      affectsLiveVote(events, live.value?.vote?.id)
    ) {
      refreshes.push(sources.live.refresh());
    }
    if (affectsSpeakers(events)) refreshes.push(sources.speakers.refresh());
    if (affectsHeadcounts(events)) {
      refreshes.push(sources.headcounts.refresh());
    }
    // A count's events are lost while the stream is down: a reconnect (its
    // `ready`) and the polling fallback read the kept one again, so a count
    // ended or expired meanwhile leaves the screen.
    if (poll) void readTally();
    if (poll || touches(["assembly"])) {
      refreshes.push(sources.assembly.refresh());
    }
    if (affectsAgenda(events)) refreshes.push(sources.agenda.refresh());
    if (poll || changesDocument) refreshes.push(sources.document.refresh());
    const amendmentsRead = amendmentsLive.handle(events);
    if (amendmentsRead) refreshes.push(amendmentsRead);
    // asyncData refreshes resolve even when they fail: only stamp the time
    // when every source is up to date.
    void Promise.all(refreshes).then(() => {
      if (!failed.value) lastUpdate.value = new Date();
    });
  }

  const { connected, polling, expired, statePushed } = useAssemblyLive(
    () => assemblyId,
    onLive,
    {
      onScroll: options.onMesaScroll,
      onPointer: options.onMesaPointer,
      onTally: options.onTally,
      onState: liveFollower.pushed,
    },
  );

  // Until the first connection is ready the screen is connecting, not
  // offline: the room must not see an alarm while the page opens.
  const everConnected = ref(false);
  watch(
    connected,
    (isConnected) => {
      if (isConnected) everConnected.value = true;
    },
    { immediate: true },
  );
  const connection = computed(() =>
    sessionConnectionState(connected.value, polling.value, everConnected.value),
  );
  /**
   * Where to sign in again once the session is gone (`expired`), back to the
   * projection afterwards. A full load: its data was read as nobody.
   */
  const signInAgainPath = computed(() =>
    localePath({ path: "/login", query: { redirect: route.fullPath } }),
  );
  const connectionLabel = computed(() => {
    if (expired.value) return t("projection.sessionExpired");
    switch (connection.value) {
      case "live":
        return t("projection.live");
      case "polling":
        return t("projection.polling");
      case "connecting":
        return t("projection.connecting");
      default:
        return t("projection.offline");
    }
  });

  // Live events only refresh what they touch, and polls only run while the
  // stream is down: a refresh that fails while the stream stays up (a 502
  // under the refetch herd of a vote) is retried here, with backoff, until it
  // succeeds. Independent of live events, so events about other sources never
  // postpone it.
  useRetryFailed(
    [
      sources.live,
      sources.assembly,
      sources.agenda,
      sources.document,
      sources.amendments,
      sources.speakers,
      sources.headcounts,
    ],
    {
      // Once the session is gone every retry would only get a 401.
      paused: () => expired.value,
      onRecovered: () => {
        lastUpdate.value = new Date();
      },
    },
  );

  // The account loaded after the page asked for the room view without it:
  // every source reads again as who it is (a 403 counted as gone is never
  // retried on its own).
  watch(roomView, () => {
    void Promise.all([
      sources.live.refresh(),
      sources.agenda.refresh(),
      sources.speakers.refresh(),
      sources.headcounts.refresh(),
      sources.document.refresh(),
      sources.amendments.refresh(),
    ]);
  });

  return {
    lastUpdate,
    expired,
    connection,
    signInAgainPath,
    connectionLabel,
  };
}
