import type { SeatingPlanDto } from "~~/shared/types/api";
import { searchSeating, type SeatView } from "./-model";
import type { SeatingPlanRef, SeatingSelection } from "./useSeatingSelection";

/**
 * «¿Dónde está…?» in Sala: the matches dim everyone else and the plan
 * centres them, Enter and the arrows step through them, and the live region
 * counts them. Also the seats pointed out for a few seconds from the tray or
 * the warnings (`showSeats`), which brings the plan back from «Lista».
 */
export function useSeatingSearch(options: {
  plan: Readonly<Ref<SeatingPlanDto | undefined>>;
  seats: Readonly<Ref<SeatView[]>>;
  seatById: Readonly<Ref<Map<string, SeatView>>>;
  planView: SeatingPlanRef;
  listWanted: Readonly<Ref<boolean>>;
  /** Back to the plan from «Lista», resolved once the route has changed. */
  hideList: () => Promise<unknown>;
  seatAriaLabel: (seat: SeatView) => string;
  selection: SeatingSelection;
}) {
  const { t } = useI18n();
  const { plan, seats, seatById, planView, listWanted, hideList } = options;
  const { focusedSeatId, announcement, trayOpen } = options.selection;

  const query = ref("");
  const matchIndex = ref(-1);
  const search = computed(() =>
    plan.value
      ? searchSeating(query.value, seats.value, plan.value)
      : { seatIds: [], unseated: 0 },
  );
  const searching = computed(() => query.value.trim().length > 0);

  function announceSearch(): void {
    if (!searching.value) {
      announcement.value = "";
      return;
    }
    const found = search.value.seatIds.length;
    const parts = [
      found > 0
        ? t("seating.search.found", { count: found }, found)
        : t("seating.search.none"),
    ];
    if (search.value.unseated > 0) {
      parts.push(
        t(
          "seating.search.unseated",
          { count: search.value.unseated },
          search.value.unseated,
        ),
      );
    }
    announcement.value = parts.join(" · ");
  }

  const showMatches = useDebounceFn(() => {
    matchIndex.value = -1;
    announceSearch();
    if (search.value.seatIds.length > 0)
      planView.value?.show(search.value.seatIds);
  }, 250);
  watch(query, () => void showMatches());

  /** Enter or the arrows of the search: one match after another. */
  function stepMatch(step: 1 | -1): void {
    const ids = search.value.seatIds;
    if (ids.length === 0) return;
    matchIndex.value =
      matchIndex.value < 0
        ? step === 1
          ? 0
          : ids.length - 1
        : (matchIndex.value + step + ids.length) % ids.length;
    const id = ids[matchIndex.value]!;
    focusedSeatId.value = id;
    planView.value?.show([id]);
    const seat = seatById.value.get(id);
    if (seat) announcement.value = options.seatAriaLabel(seat);
  }

  function clearSearch(): void {
    query.value = "";
    matchIndex.value = -1;
  }

  /** Seats pointed out from the tray or the warnings, for a few seconds. */
  const pointed = ref<string[]>([]);
  let pointedTimer: ReturnType<typeof setTimeout> | null = null;

  async function showSeats(seatIds: readonly string[]): Promise<void> {
    if (seatIds.length === 0) return;
    trayOpen.value = false;
    // From «Lista», the plan comes back first (the plan shows them once it
    // has a size, instead of fitting the room).
    if (listWanted.value) {
      await hideList();
    }
    pointed.value = [...seatIds];
    if (pointedTimer) clearTimeout(pointedTimer);
    pointedTimer = setTimeout(() => {
      pointed.value = [];
    }, 4000);
    await nextTick();
    planView.value?.show(seatIds);
  }
  onBeforeUnmount(() => {
    if (pointedTimer) clearTimeout(pointedTimer);
  });

  const highlightedSeatIds = computed(() =>
    searching.value ? search.value.seatIds : pointed.value,
  );

  return {
    query,
    matchIndex,
    search,
    searching,
    stepMatch,
    clearSearch,
    showSeats,
    highlightedSeatIds,
  };
}
