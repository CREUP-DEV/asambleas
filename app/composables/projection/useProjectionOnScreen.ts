import type { Ref } from "vue";
import type {
  AgendaDto,
  AssemblyDto,
  DocumentAmendmentsDto,
  DocumentDto,
  LiveStateDto,
  SpeakersDto,
  VoteDto,
} from "~~/shared/types/api";
import {
  screenApprovalFill,
  withFilledApprovalLine,
} from "~/composables/document/approvalFill";
import {
  amendmentCodeIn,
  usePendingConciliation,
} from "~/composables/document/pendingConciliation";
import { buildSessionAgendaRows } from "~/composables/session/sessionModel";
import {
  liveBlocEntries,
  liveSpeakers,
  PROJECTION_SPEAKERS_MAX,
} from "~/components/live-view/-model";

/** What the projection shows in its main area. */
export type ProjectionMode =
  | "recess"
  | "amendment"
  | "bloc"
  | "document"
  | "idle";

/**
 * What the Mesa puts on the projection, worked out from the room's sources:
 * the agenda rows, the document or the amendment in debate, a bloc of
 * amendments, the vote on screen, the Mesa's message, a recess, the
 * speakers' band and, from all of them, what the screen shows (`mode`).
 */
export function useProjectionOnScreen(options: {
  live: Readonly<Ref<LiveStateDto | null | undefined>>;
  agenda: Readonly<Ref<AgendaDto | null | undefined>>;
  /** Whether the page reads as the room (the page's `roomView`). */
  roomView: Readonly<Ref<boolean>>;
  refreshAgenda: () => Promise<unknown>;
  assembly: Readonly<Ref<AssemblyDto | null | undefined>>;
  document: Readonly<Ref<DocumentDto | null | undefined>>;
  /** The Mesa moved to a document still on its way. */
  documentLoading: Readonly<Ref<boolean>>;
  amendmentsDto: Readonly<Ref<DocumentAmendmentsDto | null | undefined>>;
  speakersDto: Readonly<Ref<SpeakersDto | null | undefined>>;
}) {
  const {
    live,
    agenda,
    roomView,
    refreshAgenda,
    assembly,
    document,
    documentLoading,
    amendmentsDto,
    speakersDto,
  } = options;

  // Only the items with a number: the room view also sends the item the Mesa
  // puts on screen when it is not public yet (and the items above it, without
  // their titles), and an item that stays without its title. The room never
  // reads those, except the one the Mesa itself puts on screen. An account
  // that reads as itself (not the Mesa) may also get items not public yet.
  const rows = computed(() =>
    buildSessionAgendaRows(
      agenda.value?.items ?? [],
      agenda.value?.documents ?? [],
    ).filter(
      (row) => row.number !== null || row.item.id === live.value?.agendaItemId,
    ),
  );
  const currentRow = computed(
    () =>
      rows.value.find((row) => row.item.id === live.value?.agendaItemId) ??
      null,
  );
  // The room view gets an item that is not public yet only while the Mesa has
  // it on screen, and a change of the live state does not touch the agenda:
  // fetch it again when the Mesa puts on screen an item it does not have.
  watch(
    () => live.value?.agendaItemId ?? null,
    (id) => {
      if (!roomView.value || !id) return;
      const item = agenda.value?.items.find((entry) => entry.id === id);
      if (!item || item.titleHidden) void refreshAgenda();
    },
  );
  const amendments = computed(() => amendmentsDto.value?.amendments ?? []);
  const debated = computed(() =>
    live.value?.amendmentId
      ? (amendments.value.find((item) => item.id === live.value!.amendmentId) ??
        null)
      : null,
  );
  const base = computed(() => document.value?.baseVersion?.blocks ?? []);
  /**
   * The document's text as the console shows it: voted (its approval line
   * filled in, approvalFill.ts), or as published.
   */
  const previewBlocks = computed(() => {
    const voted = document.value?.consolidatedVersion?.blocks;
    if (voted) {
      return withFilledApprovalLine(
        voted,
        screenApprovalFill(document.value?.finalVote, assembly.value),
      );
    }
    return document.value?.baseVersion?.blocks ?? [];
  });
  /**
   * Passages the final vote left pending conciliation (user's decisions of
   * 2026-11-21): marked in the text with the codes the room reads.
   */
  const { marks: pendingMarksOf } = usePendingConciliation();
  const projectionPendingMarks = computed(() =>
    pendingMarksOf(
      document.value?.consolidatedVersion,
      amendmentCodeIn(amendments.value),
    ),
  );
  const vote = computed<VoteDto | null>(() => live.value?.vote ?? null);
  const message = computed(() => live.value?.message?.trim() || null);

  /** A recess the Mesa called: the screen says so until it ends. */
  const recess = computed(() => live.value?.recess ?? null);

  /**
   * A bloc the Mesa proposes to approve together (user's decision of
   * 2026-11-19): its codes in text order, each with its main author and
   * whether it is approved yet (the amendments refresh on every outcome).
   * Or a proposal on admission (`blocPurpose`, user's decision of
   * 2026-11-21): late amendments the Mesa proposes to admit to debate or not,
   * each chip saying what was decided until the Mesa moves on.
   */
  const blocPurpose = computed(() => live.value?.amendmentBlocPurpose ?? null);
  const blocEntries = computed(() =>
    liveBlocEntries(
      live.value?.amendmentBloc,
      amendments.value,
      blocPurpose.value,
    ),
  );
  /** The bloc's amendments, marked in the list beside it. */
  const blocIds = computed(
    () => new Set(blocEntries.value.map((entry) => entry.id)),
  );
  const blocApproved = computed(
    () => blocEntries.value.filter((entry) => entry.approved).length,
  );
  /**
   * The bloc as alternatives to vote between (user's decision of
   * 2026-11-20): each option's chips, in text order, under «Opción A»,
   * «Opción B»…; null for a bloc proposed for approval.
   */
  const blocOptions = computed(() => {
    const options = live.value?.amendmentBlocOptions;
    if (!options || options.length === 0) return null;
    return options.map((ids) =>
      blocEntries.value.filter((entry) => ids.includes(entry.id)),
    );
  });

  const mode = computed<ProjectionMode>(() => {
    if (recess.value) return "recess";
    if (debated.value) return "amendment";
    if (blocEntries.value.length > 0) return "bloc";
    if (document.value || documentLoading.value) return "document";
    return "idle";
  });
  /**
   * The page takes the screen's height exactly: its boxes scroll themselves
   * (the document, and the agenda beside it or on its own), so a long agenda
   * never pushes the item in debate off the screen.
   */
  const fitsScreen = computed(() => mode.value !== "recess");

  /**
   * Who has the floor and who is next, only while the Mesa shows it: up to
   * PROJECTION_SPEAKERS_MAX waiting, of which the band shows those that fit.
   */
  const speakers = computed(() =>
    liveSpeakers(
      speakersDto.value,
      live.value?.speakersVisible ?? false,
      PROJECTION_SPEAKERS_MAX,
    ),
  );

  return {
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
  };
}
