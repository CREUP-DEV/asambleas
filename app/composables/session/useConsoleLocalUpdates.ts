import type {
  AmendmentDto,
  DocumentAmendmentsDto,
  DocumentDto,
} from "~~/shared/types/api";
import { cancelStaleRead } from "../fetch/cancelStaleRead";
import { sessionVoteMissedScreen } from "./sessionModel";
import type { ConsoleData } from "./useConsoleData";
import type { SessionAmendmentsDto } from "./-sessionConsole";

/**
 * What the Mesa console's mutations share once the server answers (part of
 * useSessionConsole, ARQ-13): the answer written into the lists it keeps,
 * what is read again and when, and a vote that missed the screen.
 */
export function useConsoleLocalUpdates(data: ConsoleData) {
  const {
    api,
    hub,
    control,
    documentId,
    documentUrl,
    documentFetch,
    document,
    amendmentsFetch,
    amendmentsDto,
    refreshAmendments,
    refreshDocument,
  } = data;
  const { connected } = hub.live;

  /**
   * Reads again what this console's own change touched besides what its
   * answer brought, unless the live stream is connected: the change's own
   * event then makes onLive read it some 300 ms later (and replaces a read
   * that started before the change), so reading it now as well only made
   * the server build it twice. Without the stream, where the next poll
   * may be 15 s away, it reads it at once.
   */
  function refreshUnlessLive(...refreshes: (() => Promise<unknown>)[]): void {
    if (connected.value) return;
    for (const refresh of refreshes) void refresh();
  }

  // Local updates ---------------------------------------------------------------

  /**
   * Stores a list of amendments a mutation answered with, if the console
   * still shows its document. A read of the list that left before the
   * mutation would land after it and put decided amendments back to
   * pending: it is replaced by one that leaves now (CON-10), unless the
   * caller reads the list again itself right after (`rereads`).
   */
  function storeAmendmentList(
    next: SessionAmendmentsDto,
    options: { rereads?: boolean } = {},
  ): void {
    if (next.documentId !== documentId.value) return;
    amendmentsDto.value = next;
    if (!options.rereads) cancelStaleRead(amendmentsFetch);
  }

  /**
   * Puts fresh amendments in the local list, so their updatedAt is current:
   * one write and at most one read for a whole batch (a bloc, the
   * alternatives, a bulk approval).
   */
  function upsertAmendments(
    updated: readonly AmendmentDto[],
    options: { rereads?: boolean } = {},
  ): void {
    const current = amendmentsDto.value;
    if (!current) return;
    const mine = updated.filter(
      (amendment) => amendment.documentId === documentId.value,
    );
    if (mine.length === 0) return;
    const next = [...current.amendments];
    for (const amendment of mine) {
      const index = next.findIndex((other) => other.id === amendment.id);
      if (index === -1) next.push(amendment);
      else next[index] = amendment;
    }
    storeAmendmentList({ ...current, amendments: next }, options);
  }

  /** Puts a fresh amendment in the local list, so its updatedAt is current. */
  function upsertAmendment(amendment: AmendmentDto): void {
    upsertAmendments([amendment]);
  }

  /** Stores the list a validation returned, if the console still shows it. */
  function storeAmendments(dto: DocumentAmendmentsDto, forDocument: string) {
    storeAmendmentList({ ...dto, documentId: forDocument });
  }

  /**
   * Stores a document a mutation returned, only if the console still shows
   * it: another Mesa member may have moved the debate (and the console with
   * it) while the request was in flight, and the fetch key now points at
   * the new document's entry. A read that left before the mutation never
   * brings the old one back (CON-10).
   */
  function storeDocument(updated: DocumentDto): void {
    if (updated.id !== documentId.value) return;
    document.value = updated;
    cancelStaleRead(documentFetch);
  }

  function documentApi(path = ""): string {
    return `${documentUrl.value ?? ""}${path}`;
  }

  function onConflict(error: unknown): void {
    if (api.isConflict(error)) {
      void refreshAmendments();
      void refreshDocument();
    }
  }

  /**
   * Whether a vote this console asked to put on screen was recorded without
   * getting there (sessionVoteMissedScreen, CON-7): its toast then says so,
   * once. The console asks who holds the projection's control at once, so
   * its indicator shows it before the next beat.
   */
  function missedScreen(
    asked: boolean,
    projected: boolean | undefined,
  ): boolean {
    const missed = sessionVoteMissedScreen(asked, projected);
    if (missed) void control.refresh();
    return missed;
  }

  return {
    refreshUnlessLive,
    storeAmendmentList,
    upsertAmendments,
    upsertAmendment,
    storeAmendments,
    storeDocument,
    documentApi,
    onConflict,
    missedScreen,
  };
}

export type ConsoleLocalUpdates = ReturnType<typeof useConsoleLocalUpdates>;
