import type { SeatView } from "./-model";
import type { SeatingPlanRef, SeatingSelection } from "./useSeatingSelection";

/**
 * A seat's details in Sala: a popover next to the seat on large screens, a
 * drawer on phones. It closes when its seat goes away, and the seat takes
 * the focus back once it closes.
 */
export function useSeatingDetails(options: {
  seatById: Readonly<Ref<Map<string, SeatView>>>;
  planView: SeatingPlanRef;
  selection: SeatingSelection;
}) {
  const { seatById, planView } = options;
  const { detailsOpen, menuOpen } = options.selection;

  const mounted = ref(false);
  onMounted(() => {
    mounted.value = true;
  });
  const wide = useMediaQuery("(min-width: 640px)");
  /** The popover on large screens, the drawer on phones, only once mounted. */
  const usePopover = computed(() => mounted.value && wide.value);

  const detailsSeatId = ref<string | null>(null);
  const detailsAnchor = shallowRef<Element | null>(null);
  const detailsSeat = computed(() =>
    detailsSeatId.value
      ? (seatById.value.get(detailsSeatId.value) ?? null)
      : null,
  );

  // The seat went away (a live change, a new layout): its details close.
  watch(detailsSeat, (seat) => {
    if (!seat) detailsOpen.value = false;
  });

  /** A popover anchored to a seat has no trigger to give the focus back to. */
  function refocusSeat(seatId: string | null): void {
    if (!seatId || !import.meta.client) return;
    const active = document.activeElement;
    if (!active || active === document.body) {
      planView.value?.seatElement(seatId)?.focus({ preventScroll: true });
    }
  }

  watch(detailsOpen, (open) => {
    if (!open) refocusSeat(detailsSeatId.value);
  });

  function openDetails(seatId: string, element: Element): void {
    menuOpen.value = false;
    detailsSeatId.value = seatId;
    detailsAnchor.value = element;
    detailsOpen.value = true;
  }

  return {
    usePopover,
    detailsSeatId,
    detailsAnchor,
    detailsSeat,
    refocusSeat,
    openDetails,
  };
}
