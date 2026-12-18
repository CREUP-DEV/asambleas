import type { LiveEventDto } from "~~/shared/types/api";
import { useRetryFailed, type RetryableSource } from "../fetch/lastGoodData";
import {
  affectsDocumentAmendments,
  affectsDocumentDto,
} from "../assembly/-liveFilters";
import {
  affectsSessionProgress,
  consoleConnectionState,
  sessionConnectionState,
} from "./sessionModel";
import type { ConsoleData } from "./useConsoleData";
import type { ConsoleRoom } from "./useConsoleRoom";
import type { ConsoleProgress } from "./useConsoleProgress";
import type { ConsoleLiveState } from "./useConsoleLiveState";

/**
 * How the Mesa console keeps up with the room (part of useSessionConsole,
 * ARQ-13): live events read again only what they touch, a failed read is
 * retried, and the connection badge says how fresh what it shows is.
 */
export function useConsoleSync(
  data: ConsoleData,
  room: ConsoleRoom,
  progress: ConsoleProgress,
  liveStateActions: ConsoleLiveState,
) {
  const {
    hub,
    control,
    sharedAgenda,
    agendaStatus,
    refreshAgenda,
    liveFollower,
    liveState,
    liveStatus,
    liveStale,
    liveFailed,
    refreshLive,
    documentId,
    document,
    documentStatus,
    documentStale,
    documentFailed,
    refreshDocument,
    amendmentsStatus,
    amendmentsStale,
    amendmentsFailed,
    refreshAmendments,
  } = data;
  const { speakers, headcounts } = room;
  const {
    itemVotesFetch,
    itemVotesStale,
    itemVotesFailed,
    refreshItemVotes,
    progressFetch,
    progressStale,
    progressFailed,
    refreshProgress,
  } = progress;
  const { resendFormTally } = liveStateActions;

  // Live updates --------------------------------------------------------------

  function refreshAll(): Promise<unknown> {
    return Promise.all([
      hub.refresh(),
      refreshAgenda(),
      refreshLive(),
      refreshDocument(),
      refreshAmendments(),
      speakers.refresh(),
      headcounts.refresh(),
      refreshItemVotes(),
      refreshProgress(),
    ]);
  }

  function onLive(events: LiveEventDto[]): void {
    speakers.onLive(events);
    headcounts.onLive(events);
    if (events.some((event) => event.type === "poll")) {
      // Changes were missed, maybe a restart: ask who holds control now,
      // and put the open form's count back on screen.
      void control.refresh().then(resendFormTally);
      // The hub refreshes the assembly itself on poll events, and the
      // shared agenda follows them on its own (useAssemblyAgenda).
      void Promise.all([
        refreshLive(),
        refreshDocument(),
        refreshAmendments(),
        refreshItemVotes(),
        refreshProgress(),
      ]);
      return;
    }
    const current = documentId.value;
    const finalVoteId = document.value?.finalVote?.id ?? null;
    let live = false;
    let amendmentsChanged = false;
    let itemVotesChanged = false;
    let progressChanged = false;
    const projectedVoteId = liveState.value?.vote?.id ?? null;
    // Control of the projection moved: this console asks who holds it now.
    if (events.some((event) => event.entityType === "projection")) {
      void control.refresh();
    }
    // Not on every vote or answer of one of its amendments: only what may
    // change the DocumentDto (affectsDocumentDto), its final vote's
    // unanimity included.
    const documentChanged = affectsDocumentDto(events, current, finalVoteId);
    // A move of the Mesa came pushed (onLiveState) unless no push covered
    // it; the speakers and the progress follow it either way (the watch on
    // the live state, sessionLiveMoved).
    const livePushed = statePushed();
    for (const event of events) {
      if (event.entityType === "live" && !livePushed) live = true;
      // The Mesa ticks an item in the sheet, or a document, the agenda or
      // a vote the sheet's rule reads changes how an item stands
      // (affectsSessionProgress); the live state moving to another
      // document or item is watched apart (sessionLiveMoved).
      if (affectsSessionProgress(event, finalVoteId)) progressChanged = true;
      if (event.entityType === "vote") {
        // A vote with no document is an agenda item's (recorded, voided or
        // made unanimous, here or from the control sheet).
        if (!event.documentId) itemVotesChanged = true;
        // The vote on screen changed without the live state moving (its
        // unanimity): read the live state again for its new copy.
        if (event.entityId === projectedVoteId) live = true;
      }
      // As the room reads it (affectsDocumentAmendments): its document, and
      // the assembly opening or closing, which changes what may be done.
      const touchesCurrent = affectsDocumentAmendments([event], current);
      if (touchesCurrent) amendmentsChanged = true;
    }
    if (live) void refreshLive();
    if (documentChanged) void refreshDocument();
    if (amendmentsChanged) void refreshAmendments();
    if (itemVotesChanged) void refreshItemVotes();
    if (progressChanged) void refreshProgress();
  }

  const { connected, polling, statePushed, expired } = hub.live;
  hub.onLive(onLive);
  hub.onLiveState(liveFollower.pushed);

  // Live events only refresh what they touch, and polls only run while the
  // stream is down: a read that fails while the stream stays up (a 502
  // under the refetch herd of a vote) is retried here with backoff until it
  // succeeds, as on Directo and the projection (SES-10). Paused once the
  // session is gone: every retry would only get a 401.
  const reads: RetryableSource[] = [
    { failed: liveFailed, status: liveStatus, refresh: refreshLive },
    { failed: hub.failed, status: hub.status, refresh: hub.refresh },
    {
      failed: sharedAgenda.failed,
      status: agendaStatus,
      refresh: refreshAgenda,
    },
    {
      failed: documentFailed,
      status: documentStatus,
      refresh: refreshDocument,
    },
    {
      failed: amendmentsFailed,
      status: amendmentsStatus,
      refresh: refreshAmendments,
    },
    {
      failed: itemVotesFailed,
      status: itemVotesFetch.status,
      refresh: refreshItemVotes,
    },
    {
      failed: progressFailed,
      status: progressFetch.status,
      refresh: refreshProgress,
    },
    {
      failed: speakers.failed,
      status: speakers.status,
      refresh: speakers.refresh,
    },
    {
      failed: headcounts.failed,
      status: headcounts.status,
      refresh: headcounts.refresh,
    },
  ];
  const { retryNow } = useRetryFailed(reads, {
    paused: () => expired.value,
  });
  /** Some read failed and has not recovered yet (the badge's amber). */
  const readsFailed = computed(() =>
    reads.some((source) => source.failed.value),
  );
  /**
   * Some failed read keeps data received earlier on screen, as Directo
   * reads it: the badge then says «Mostrando los últimos datos recibidos»;
   * when what failed never arrived, «No se han podido cargar los datos».
   */
  const readsStale = computed(() =>
    [
      liveStale,
      hub.stale,
      sharedAgenda.stale,
      documentStale,
      amendmentsStale,
      itemVotesStale,
      progressStale,
      speakers.stale,
      headcounts.stale,
    ].some((stale) => stale.value),
  );
  const retryingReads = ref(false);
  /** «Reintentar» on the badge: reads again at once what failed. */
  async function retryReads(): Promise<void> {
    if (retryingReads.value) return;
    retryingReads.value = true;
    try {
      await retryNow();
    } finally {
      retryingReads.value = false;
    }
  }

  // Until the first connection is ready the console is connecting, not
  // offline: the badge must not alarm the Mesa while the page opens. While
  // the stream is up but a read has not recovered, it says that what it
  // shows may be behind (SES-10, user's decision of 2026-12-09).
  const everConnected = ref(false);
  watch(
    connected,
    (isConnected) => {
      if (isConnected) everConnected.value = true;
    },
    { immediate: true },
  );
  const connection = computed(() =>
    consoleConnectionState(
      sessionConnectionState(
        connected.value,
        polling.value,
        everConnected.value,
      ),
      readsFailed.value,
    ),
  );

  return {
    connected,
    polling,
    connection,
    readsStale,
    retryReads,
    retryingReads,
    refreshAll,
  };
}

export type ConsoleSync = ReturnType<typeof useConsoleSync>;
