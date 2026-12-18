import type {
  ItemVotesDto,
  SessionProgressDto,
  VoteDto,
} from "~~/shared/types/api";
import { sessionMarkAction } from "~~/shared/utils/sessionProgress";
import { staleSheetRow } from "~/composables/control-sheet/-model";
import { cancelStaleRead } from "../fetch/cancelStaleRead";
import { keepLastGoodData } from "../fetch/lastGoodData";
import {
  sessionItemGoneThrough,
  sessionLiveMoved,
  type SessionAgendaRow,
  type SessionLivePointer,
} from "./sessionModel";
import type { ConsoleData } from "./useConsoleData";
import type { ConsoleRoom } from "./useConsoleRoom";

/**
 * How far the session has gone, as the Mesa console reads it (part of
 * useSessionConsole, ARQ-13): the votes on agenda items, the documents
 * projected and where each item stands, and the Mesa's treated mark.
 */
export function useConsoleProgress(data: ConsoleData, room: ConsoleRoom) {
  const {
    api,
    toast,
    t,
    param,
    assemblyUrl,
    canModerate,
    agenda,
    liveState,
    busy,
  } = data;
  const { speakers } = room;

  // Agenda item votes: the votes on agenda items themselves (a
  // ratification, an election), voided ones too, from which the item in
  // debate reads its vote in force. Only the Mesa reads them, as itself:
  // never with the room view. A failed read keeps the last good list; with
  // none, the item offers its vote without a status line.
  const itemVotesFetch = useAsyncData(
    () => `session-item-votes-${param.value}`,
    () =>
      canModerate.value
        ? api.get<ItemVotesDto>(`${assemblyUrl.value}/item-votes`)
        : Promise.resolve(null),
    { server: false, watch: [canModerate] },
  );
  const {
    data: itemVotesDto,
    stale: itemVotesStale,
    failed: itemVotesFailed,
  } = keepLastGoodData(itemVotesFetch, { resetOn: param });
  const itemVotes = computed<VoteDto[]>(() => itemVotesDto.value?.votes ?? []);
  /**
   * The list has come at least once: only then does a vote dialog know
   * which vote of its item it saw (CON-8); before, it checks nothing.
   */
  const itemVotesReady = computed(() => itemVotesDto.value != null);

  function refreshItemVotes(): Promise<void> {
    return itemVotesFetch.refresh();
  }

  // How far the session has gone: the documents projected and where each
  // item stands (the control sheet's rule; the Mesa's mark is set when the
  // Mesa presents an item, and undone or set again from here). The Mesa
  // only, as itself; a failed read keeps the last good marks, and with none
  // the console marks nothing.
  const progressFetch = useAsyncData(
    () => `session-progress-${param.value}`,
    () =>
      canModerate.value
        ? api.get<SessionProgressDto>(`${assemblyUrl.value}/session-progress`)
        : Promise.resolve(null),
    { server: false, watch: [canModerate] },
  );
  const {
    data: progressDto,
    stale: progressStale,
    failed: progressFailed,
  } = keepLastGoodData(progressFetch, { resetOn: param });
  const projectedDocumentIds = computed(
    () => new Set(progressDto.value?.projectedDocumentIds ?? []),
  );
  /**
   * Where each agenda item stands, by the control sheet's own rule
   * (sessionTreatedItems on the server): treated or not and why, whether it
   * waits for a vote, and the mark's token.
   */
  const itemTreatments = computed(
    () =>
      new Map(
        (progressDto.value?.items ?? []).map((entry) => [entry.id, entry]),
      ),
  );
  const treatedItemIds = computed(
    () =>
      new Set(
        (progressDto.value?.items ?? [])
          .filter((entry) => entry.treated)
          .map((entry) => entry.id),
      ),
  );

  /**
   * The Mesa has gone through the item: treated, or one of its documents
   * has been on screen (an item presented while it waited for a vote is
   * never marked treated).
   */
  function itemGoneThrough(row: SessionAgendaRow): boolean {
    return sessionItemGoneThrough(
      row,
      treatedItemIds.value,
      projectedDocumentIds.value,
    );
  }

  function refreshProgress(): Promise<void> {
    return progressFetch.refresh();
  }

  // The Mesa's speaking turns follow the agenda item in debate, and the
  // progress marks a document projected the first time it goes on screen
  // (without an event of its own): both are read again only when the live
  // state moves to another item or document, not on every move of the
  // debate (sessionLiveMoved). Watching the live state itself catches a
  // move this console stored from its own request as well as one read on
  // a live event.
  watch(
    (): SessionLivePointer | undefined =>
      liveState.value
        ? {
            documentId: liveState.value.documentId,
            agendaItemId: liveState.value.agendaItemId,
          }
        : undefined,
    (next, previous) => {
      const moved = sessionLiveMoved(previous, next);
      if (moved.speakers) void speakers.refresh();
      if (moved.progress) void refreshProgress();
    },
  );

  /** Where an agenda item stands in the session, or null while unknown. */
  function itemTreatment(itemId: string) {
    return itemTreatments.value.get(itemId) ?? null;
  }

  /**
   * Whether the Mesa can set (`mark`) or undo (`unmark`) the treated mark
   * of an item from the console (sessionMarkAction): undo a mark, the one
   * left on an item now waiting for a vote included, set it only on an item
   * neither treated nor waiting for a vote.
   */
  function itemMarkAction(itemId: string): "mark" | "unmark" | null {
    if (!canModerate.value) return null;
    const entry = itemTreatment(itemId);
    return entry ? sessionMarkAction(entry) : null;
  }

  /**
   * Sets or undoes the Mesa's treated mark of an item, as the control sheet
   * does (PATCH .../control-sheet/items/[item], with the mark's token): a
   * mark someone changed meanwhile reads again and says so.
   */
  async function setItemTreated(
    itemId: string,
    value: boolean,
  ): Promise<boolean> {
    const key = `treated-${itemId}`;
    if (busy.value[key]) return false;
    const token = itemTreatment(itemId)?.token ?? null;
    busy.value = { ...busy.value, [key]: true };
    try {
      await api.send(
        `${assemblyUrl.value}/control-sheet/items/${encodeURIComponent(itemId)}`,
        {
          method: "PATCH",
          body: { treated: { value, updatedAt: token } },
        },
      );
      return true;
    } catch (error) {
      if (staleSheetRow(error)) {
        toast.add({
          title: t("controlSheet.panel.stale"),
          color: "warning",
          icon: "i-lucide-refresh-ccw",
        });
      } else {
        api.notifyError(error, "session.progress.markFailed");
      }
      return false;
    } finally {
      // The button waits for the progress read again (MES-7): released
      // before it, a second click would send the mark's old token and get
      // a 409 for what had just gone through.
      try {
        await refreshProgress();
      } finally {
        const { [key]: _done, ...rest } = busy.value;
        busy.value = rest;
      }
    }
  }

  /**
   * Where a document stands in the session: `treated` once its own item
   * (its automatic sub-item, or the item it hangs from) reads treated,
   * `projected` once the Mesa put it on screen, else null.
   */
  function documentProgress(
    documentId: string,
  ): "treated" | "projected" | null {
    const owner = agenda.value?.documents.find(
      (entry) => entry.id === documentId,
    );
    if (owner && treatedItemIds.value.has(owner.agendaItemId)) return "treated";
    return projectedDocumentIds.value.has(documentId) ? "projected" : null;
  }

  /**
   * Puts a vote a mutation returned in the list, replacing its old copy;
   * a read that left before it never brings the old copy back (CON-10).
   */
  function storeItemVote(vote: VoteDto): void {
    const current = itemVotesDto.value?.votes ?? [];
    const index = current.findIndex((other) => other.id === vote.id);
    const next = [...current];
    if (index === -1) next.push(vote);
    else next[index] = vote;
    itemVotesDto.value = { votes: next };
    cancelStaleRead(itemVotesFetch);
  }

  return {
    itemVotesFetch,
    itemVotesStale,
    itemVotesFailed,
    itemVotes,
    itemVotesReady,
    refreshItemVotes,
    progressFetch,
    progressStale,
    progressFailed,
    projectedDocumentIds,
    treatedItemIds,
    itemGoneThrough,
    refreshProgress,
    itemTreatment,
    itemMarkAction,
    setItemTreated,
    documentProgress,
    storeItemVote,
  };
}

export type ConsoleProgress = ReturnType<typeof useConsoleProgress>;
