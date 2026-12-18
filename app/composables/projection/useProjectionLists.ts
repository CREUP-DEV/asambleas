import type { Ref } from "vue";
import type { AmendmentDto, LiveStateDto } from "~~/shared/types/api";
import type { SessionAgendaRow } from "~/composables/session/sessionModel";
import { joinCodes } from "~~/shared/utils/content/joinCodes";
import {
  liveAmendmentRows,
  liveAmendmentStats,
  liveTransactedCodes,
  type LiveBlocEntry,
} from "~/components/live-view/-model";

/**
 * The lists beside what the projection has on screen: the agenda, and the
 * document's amendments beside an amendment or a bloc, with their counts.
 * Each keeps its current row in the middle of its box.
 *
 * Beside a document the agenda keeps to the screen's height: it scrolls
 * itself so the item in debate stays in view. The item in debate sits in
 * the middle of the agenda whenever the list allows it (user's decision of
 * 2026-11-19), so the room sees the items before and after it; moving on
 * scrolls there smoothly. Only the list scrolls, never the page.
 */
export function useProjectionLists(options: {
  live: Readonly<Ref<LiveStateDto | null | undefined>>;
  rows: Readonly<Ref<SessionAgendaRow[]>>;
  amendments: Readonly<Ref<AmendmentDto[]>>;
  debated: Readonly<Ref<AmendmentDto | null>>;
  blocEntries: Readonly<Ref<LiveBlocEntry[]>>;
}) {
  const { live, rows, amendments, debated, blocEntries } = options;
  const { t, locale } = useI18n();

  /** The agenda's list (template ref). */
  const agendaNav = ref<HTMLElement | null>(null);
  /**
   * The document's amendments beside the amendment on screen: the one on
   * screen sits in the middle too (template ref).
   */
  const amendmentsNav = ref<HTMLElement | null>(null);
  /** The lists last placed: a new one (another mode) is placed at once. */
  const placed = new WeakSet<HTMLElement>();

  /** Scrolls a list so its current row sits in the middle of its box. */
  function centerCurrent(box: HTMLElement | null): void {
    // The row on screen, or the first one of a bloc.
    const current = box?.querySelector<HTMLElement>(
      "[aria-current], [data-marked]",
    );
    // Not laid out yet (hidden, or before the first layout): the first
    // placement that counts is the one that can measure, and it jumps.
    if (!box || !current || box.clientHeight === 0) return;
    const boxRect = box.getBoundingClientRect();
    const rect = current.getBoundingClientRect();
    const top =
      rect.top -
      boxRect.top +
      box.scrollTop -
      (box.clientHeight - rect.height) / 2;
    box.scrollTo({
      top: Math.max(0, top),
      // A list placed for the first time (the screen opening, or another
      // mode's list) goes there at once; moving on in it glides.
      behavior: placed.has(box) ? motionScrollBehavior() : "auto",
    });
    placed.add(box);
  }

  watch(
    () => [live.value?.agendaItemId, agendaNav.value, rows.value.length],
    () => centerCurrent(agendaNav.value),
    { flush: "post" },
  );

  /**
   * The document's amendments beside the amendment on screen, in the order
   * attendees read them (liveAmendmentRows: published ones only), the one on
   * screen highlighted (user's decision of 2026-11-20).
   */
  const amendmentRows = computed(() =>
    liveAmendmentRows(amendments.value, debated.value?.id ?? null, {
      byAnswer: true,
    }),
  );
  watch(
    () => [
      debated.value?.id,
      blocEntries.value[0]?.id,
      amendmentsNav.value,
      amendmentRows.value.length,
    ],
    () => centerCurrent(amendmentsNav.value),
    { flush: "post" },
  );
  // Its box changes size with the screen, and the text font may land after
  // the first layout: the one on screen goes back to the middle.
  useResizeObserver(amendmentsNav, () => centerCurrent(amendmentsNav.value));
  onMounted(() => {
    void window.document.fonts?.ready.then(() =>
      centerCurrent(amendmentsNav.value),
    );
  });

  /** A transactional on screen names the amendments it combines. */
  const transacted = computed(() => {
    const codes = debated.value
      ? liveTransactedCodes(debated.value, amendments.value)
      : [];
    return codes.length > 0
      ? t(
          "projection.transacts",
          { codes: joinCodes(codes, locale.value) },
          codes.length,
        )
      : null;
  });

  // Only what the room can read. The room view already gets published
  // amendments only; liveAmendmentRows keeps to them for an account that
  // reads as itself (an author also gets its own unpublished ones).
  const amendmentStats = computed(() =>
    liveAmendmentStats(liveAmendmentRows(amendments.value, null)),
  );

  // Each number with its own plural («1 aprobada · 3 por decidir»), joined.
  const amendmentCount = (
    piece: "approved" | "approvedShort" | "undecided" | "total",
    count: number,
  ) => t(`projection.amendmentCount.${piece}`, { count }, count);
  /** Above the list: «2 aprobadas · 3 por decidir». */
  const amendmentCountsCompact = computed(() =>
    [
      amendmentCount("approvedShort", amendmentStats.value.approved),
      amendmentCount("undecided", amendmentStats.value.undecided),
    ].join(" · "),
  );
  /** Under the document's title: «1 enmienda aprobada · 3 por decidir · 4 en total». */
  const amendmentCountsFull = computed(() =>
    [
      amendmentCount("approved", amendmentStats.value.approved),
      amendmentCount("undecided", amendmentStats.value.undecided),
      amendmentCount("total", amendmentStats.value.total),
    ].join(" · "),
  );

  return {
    agendaNav,
    amendmentsNav,
    amendmentRows,
    transacted,
    amendmentStats,
    amendmentCountsCompact,
    amendmentCountsFull,
  };
}
