import type { MaybeRefOrGetter } from "vue";
import type {
  AmendmentDto,
  AssemblyDto,
  DocumentAmendmentsDto,
  DocumentDto,
  LiveStateDto,
} from "~~/shared/types/api";
import {
  DEFAULT_ASSEMBLY_SETTINGS,
  type AssemblySettings,
} from "~~/shared/constants/domain";
import { isSessionInProgress } from "~~/shared/utils/sessionGate";
import { useApi } from "../api/useApi";
import {
  requireCurrentAssembly,
  useAssemblyAgenda,
} from "../assembly/useCurrentAssembly";
import {
  keepLastGoodData,
  onlyForKey,
  showStaleDataInPage,
} from "../fetch/lastGoodData";
import { followLiveState } from "../live/-liveState";
import {
  buildSessionAgendaRows,
  sessionAmendmentStage,
  type SessionAmendmentStage,
} from "./sessionModel";
import { useSessionTransactionalsOver } from "./useSessionTransactionalsOver";
import { useProjectionControl } from "./useProjectionControl";
import type { SessionAmendmentsDto, SessionCursor } from "./-sessionConsole";

/**
 * The Mesa console's reads (part of useSessionConsole, ARQ-13): the
 * assembly and its agenda from the hub, the live state, the control of the
 * projection and what this console works on (`debate`), the document it
 * shows and its amendments; and what every mutation shares (the API, the
 * toasts, the busy keys, `requireInSession`).
 */
export function useConsoleData(assemblyParam: MaybeRefOrGetter<string>) {
  const api = useApi();
  const toast = useToast();
  const { t, te } = useI18n();

  // The console runs only inside the assembly hub
  // (app/pages/asambleas/[assembly].vue), which holds the assembly and the
  // one live stream of the tab: it never fetches or listens by itself.
  const hub = requireCurrentAssembly("useSessionConsole");

  const param = computed(() => toValue(assemblyParam));
  const assemblyUrl = computed(() =>
    hub.assembly.value
      ? hub.apiBase.value
      : `/api/assemblies/${encodeURIComponent(param.value)}`,
  );

  // Data ----------------------------------------------------------------------

  // Every fetch below keeps its last good data when a refresh fails (venue
  // Wi-Fi, a server restart), so the console never empties mid-session; the
  // hub keeps the assembly the same way.
  const assembly = computed<AssemblyDto | null>(
    () => hub.assembly.value ?? null,
  );
  const assemblyPending = computed(() => hub.pending.value);

  // The agenda every page of the hub shares (useAssemblyAgenda): one key per
  // assembly, refetched on the agenda pages' live filter
  // (shouldRefetchAgenda, a poll included), its titles filled in and its
  // stale notice shown. Not awaited, as the console never was.
  const sharedAgenda = useAssemblyAgenda();
  const {
    data: agenda,
    status: agendaStatus,
    error: agendaError,
  } = sharedAgenda;
  /**
   * Reads the agenda again after this console's own change, replacing a read
   * on its way that may have left before it (the shared fetch defers).
   */
  const refreshAgenda = (): Promise<void> =>
    sharedAgenda.refresh({ dedupe: "cancel" });

  /**
   * The live state in order (`updatedAt`): pushed on the stream after each
   * move of the Mesa (onLiveState), read on a poll, a reconnection, a
   * change of the vote on screen or when no push covered a batch, and
   * answered by this console's own changes (setLive).
   */
  const liveFollower = followLiveState({
    apply: (state) => {
      liveState.value = state;
    },
  });
  if (getCurrentScope()) onScopeDispose(liveFollower.dispose);
  const liveFetch = useAsyncData(
    () => `session-live-${param.value}`,
    // The signal: a refresh that replaces this read stops its download
    // (REC-9), here and in the document's and the amendments' reads.
    (_app, { signal }) =>
      api
        .get<LiveStateDto>(`${assemblyUrl.value}/live-state`, undefined, {
          signal,
        })
        .then((state) => liveFollower.fetched(state) ?? state),
  );
  const { status: liveStatus, refresh: refreshLive } = liveFetch;
  const {
    data: liveState,
    stale: liveStale,
    failed: liveFailed,
  } = keepLastGoodData(liveFetch, {
    resetOn: param,
  });
  liveFollower.fetched(liveState.value ?? null);

  // Control of the projection (user's decision of 2026-11-19) -------------------

  /**
   * One console tab of the Mesa controls what is on screen
   * (useProjectionControl). Every other console works on its own: its debate
   * actions move only its own `cursor`, and what it records goes on no
   * screen (the server decides that, whatever the console sends).
   */
  const control = useProjectionControl(assemblyUrl);
  const inControl = computed(() => control.inControl.value);

  /**
   * What this console works on without control: an agenda item, a document
   * and an amendment of its own. Null follows the projection (a console
   * that has not moved on its own, or went back to what is on screen).
   */
  const cursor = ref<SessionCursor | null>(null);
  // Losing control, or gaining it: back to following what is on screen.
  watch(inControl, () => {
    cursor.value = null;
  });

  /**
   * What the console works on, shaped like the live state: the projection
   * itself with control, else this console's cursor over it (the vote on
   * screen only while the cursor is where the projection is).
   */
  const debate = computed<LiveStateDto | null>(() => {
    const live = liveState.value ?? null;
    const own = cursor.value;
    if (inControl.value || !own || !live) return live;
    const onScreen =
      own.agendaItemId === live.agendaItemId &&
      own.documentId === live.documentId &&
      own.amendmentId === live.amendmentId;
    // A bloc is only projected with control: away from the screen there is
    // none (SessionCursor carries no bloc).
    return {
      ...live,
      agendaItemId: own.agendaItemId,
      documentId: own.documentId,
      amendmentId: own.amendmentId,
      amendmentBloc: onScreen ? live.amendmentBloc : [],
      amendmentBlocOptions: onScreen ? live.amendmentBlocOptions : null,
      amendmentBlocPurpose: onScreen ? live.amendmentBlocPurpose : null,
      vote: onScreen ? live.vote : null,
      voteDecision: onScreen ? live.voteDecision : null,
    };
  });
  /** This console works on something else than what is on screen. */
  const awayFromScreen = computed(() => {
    const live = liveState.value;
    const own = debate.value;
    if (inControl.value || !live || !own) return false;
    return (
      own.agendaItemId !== live.agendaItemId ||
      own.documentId !== live.documentId ||
      own.amendmentId !== live.amendmentId
    );
  });
  /** Back to what is on screen, following it from now on. */
  function followScreen(): void {
    cursor.value = null;
    const id = liveState.value?.documentId;
    if (id) documentId.value = id;
  }
  /** Takes control of the projection: the console follows what is on it. */
  async function takeControl(): Promise<boolean> {
    const ok = await control.take();
    if (ok) followScreen();
    return ok;
  }

  const settings = computed<AssemblySettings>(() => ({
    ...DEFAULT_ASSEMBLY_SETTINGS,
    ...(assembly.value?.settings ?? {}),
  }));
  const canModerate = computed(() => assembly.value?.can.moderate ?? false);
  /**
   * The session is open: only then does the Mesa project or record
   * anything (shared/utils/sessionGate.ts; the server refuses it too).
   */
  const inSession = computed(() => isSessionInProgress(assembly.value?.status));

  const agendaRows = computed(() =>
    buildSessionAgendaRows(
      agenda.value?.items ?? [],
      agenda.value?.documents ?? [],
    ),
  );
  /**
   * The document the console shows. It follows the one in debate; with
   * nothing in debate it shows none until the Mesa opens one from the
   * agenda (never a document picked for it, which read as if it were in
   * debate before the session opened).
   */
  const documentId = ref<string | null>(null);

  watch(
    () => debate.value?.documentId ?? null,
    (id) => {
      if (id) documentId.value = id;
    },
    { immediate: true },
  );

  // Another agenda item in debate without a document: the document of the
  // item left (or one opened from the agenda) goes too (user's decision of
  // 2026-11-19), so the console never shows the previous item's text.
  watch(
    () => debate.value?.agendaItemId ?? null,
    (itemId, previous) => {
      if (itemId === previous || previous === undefined) return;
      if (!debate.value?.documentId) documentId.value = null;
    },
  );

  const documentUrl = computed(() =>
    documentId.value
      ? `${assemblyUrl.value}/documents/${encodeURIComponent(documentId.value)}`
      : null,
  );

  const documentFetch = useAsyncData(
    () => `session-document-${documentId.value ?? "none"}`,
    (_app, { signal }) =>
      documentUrl.value
        ? api.get<DocumentDto>(documentUrl.value, undefined, { signal })
        : Promise.resolve(null),
  );
  const {
    status: documentStatus,
    error: documentError,
    refresh: refreshDocument,
  } = documentFetch;
  // Switching documents forgets the kept one: it must never stand in for
  // the document now under debate.
  const {
    data: fetchedDocument,
    stale: documentStale,
    failed: documentFailed,
  } = keepLastGoodData(documentFetch, { resetOn: documentId });
  // Nor may the previous document's DTO, which Nuxt carries into the new
  // key's entry until it loads: the panels show their loading state, so no
  // final vote typed for the old document reaches the new one's URL.
  const document = onlyForKey(
    fetchedDocument,
    documentId,
    (fetched) => fetched.id,
  );

  const amendmentsFetch = useAsyncData(
    () => `session-amendments-${documentId.value ?? "none"}`,
    async (_app, { signal }): Promise<SessionAmendmentsDto | null> => {
      // Tagged with the document it was fetched for: the DTO carries no
      // document id, and an empty list would say nothing either.
      const forDocument = documentId.value;
      const url = documentUrl.value;
      if (!forDocument || !url) return null;
      const dto = await api.get<DocumentAmendmentsDto>(
        `${url}/amendments`,
        undefined,
        { signal },
      );
      return { ...dto, documentId: forDocument };
    },
  );
  const {
    status: amendmentsStatus,
    error: amendmentsError,
    refresh: refreshAmendments,
  } = amendmentsFetch;
  const {
    data: fetchedAmendments,
    stale: amendmentsStale,
    failed: amendmentsFailed,
  } = keepLastGoodData(amendmentsFetch, { resetOn: documentId });
  // The previous document's list, carried like its DTO, would count its
  // undecided amendments (or none) against the new document.
  const amendmentsDto = onlyForKey(
    fetchedAmendments,
    documentId,
    (fetched) => fetched.documentId,
  );

  // The connection badge says that a read failed, in place of the shared
  // toast, the hub's assembly and agenda included (SES-10, user's decision
  // of 2026-12-09).
  showStaleDataInPage();

  const amendments = computed(() => amendmentsDto.value?.amendments ?? []);
  const relations = computed(() => amendmentsDto.value?.relations ?? []);
  /** The Mesa's wordings of passages where approved amendments collide. */
  const wordings = computed(() => amendmentsDto.value?.wordings ?? []);
  const byId = computed(
    () =>
      new Map(amendments.value.map((amendment) => [amendment.id, amendment])),
  );
  const base = computed(() => document.value?.baseVersion?.blocks ?? []);
  /** The pending transactionals over an amendment, in words (SES-3). */
  const transactionalsOver = useSessionTransactionalsOver(byId);
  /**
   * What an amendment the main presenter accepts becomes in this document:
   * "incorporate" puts it in the text at once, without a vote.
   */
  const incorporatesAccepted = computed(
    () => document.value?.acceptedAmendments === "incorporate",
  );

  /** Short label of an amendment: its code, or "#n" before it has one. */
  function label(id: string): string {
    const amendment = byId.value.get(id);
    if (!amendment) {
      // A passage the Mesa worded reads «Mesa» in the consolidated text.
      return wordings.value.some((wording) => wording.id === id)
        ? t("session.wording.code")
        : "?";
    }
    return amendment.code ?? (amendment.number ? `#${amendment.number}` : "?");
  }

  /**
   * Where an amendment stands in the session (sessionAmendmentStage), with
   * the document's other amendments, so a transactional another one got
   * ahead of reads as superseded.
   */
  function stageOf(amendment: AmendmentDto): SessionAmendmentStage {
    return sessionAmendmentStage(amendment, byId.value);
  }

  /** Mutations in flight, by amendment id or action name. */
  const busy = ref<Record<string, boolean>>({});

  /**
   * Whether the session is open, saying so when it is not: the buttons that
   * project or record are disabled then, and this stops what a menu, a
   * shortcut or a dialog left open would still send.
   */
  function requireInSession(): boolean {
    if (inSession.value) return true;
    toast.add({
      id: "session-not-open",
      title: t("session.notInSession"),
      description: t("common.errors.sessionNotOpen"),
      color: "warning",
      icon: "i-lucide-lock",
    });
    return false;
  }

  async function track<T>(key: string, run: () => Promise<T>): Promise<T> {
    busy.value = { ...busy.value, [key]: true };
    try {
      return await run();
    } finally {
      busy.value = Object.fromEntries(
        Object.entries(busy.value).filter(([other]) => other !== key),
      );
    }
  }

  return {
    api,
    toast,
    t,
    te,
    hub,
    param,
    assemblyUrl,
    assembly,
    assemblyPending,
    sharedAgenda,
    agenda,
    agendaStatus,
    agendaError,
    refreshAgenda,
    liveFollower,
    liveStatus,
    refreshLive,
    liveState,
    liveStale,
    liveFailed,
    control,
    inControl,
    cursor,
    debate,
    awayFromScreen,
    followScreen,
    takeControl,
    settings,
    canModerate,
    inSession,
    agendaRows,
    documentId,
    documentUrl,
    documentFetch,
    documentStatus,
    documentError,
    refreshDocument,
    documentStale,
    documentFailed,
    document,
    amendmentsFetch,
    amendmentsStatus,
    amendmentsError,
    refreshAmendments,
    amendmentsStale,
    amendmentsFailed,
    amendmentsDto,
    amendments,
    relations,
    wordings,
    byId,
    base,
    transactionalsOver,
    incorporatesAccepted,
    label,
    stageOf,
    busy,
    requireInSession,
    track,
  };
}

export type ConsoleData = ReturnType<typeof useConsoleData>;
