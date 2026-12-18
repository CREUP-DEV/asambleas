import type { PlacementTarget, SeatingPick } from "./-placing";

/** A placing that does not simply fit, until it is answered. */
export interface SeatingPlacingQuestion {
  pick: SeatingPick;
  target: PlacementTarget;
  /** The seat it was dropped on. */
  seatId: string;
}

/** What the page's SeatingPlan (`ref="planView"`) offers its composables. */
export interface SeatingPlanHandle {
  fit: () => void;
  show: (seatIds: readonly string[]) => void;
  focusSeat: (id: string) => void;
  seatElement: (id: string) => SVGGElement | null;
  middleOfView: () => { x: number; y: number };
}

/** The page's template ref to its SeatingPlan, null until it is drawn. */
export type SeatingPlanRef = Readonly<Ref<SeatingPlanHandle | null>>;

/**
 * What Sala has selected, picked or open across its blocks (the mode tabs,
 * the search, a seat's details and menu, «Colocar», «Proponer reparto»,
 * «Editar sala»), and the live region that says what happened. Only state:
 * the composables of the page (useSeatingView, useSeatingPick, …) read and
 * write it, so changing the mode can clear what another block opened.
 */
export function useSeatingSelection() {
  const focusedSeatId = ref<string | null>(null);
  /** Editar sala: the seat or chair being edited. */
  const selectedSeatId = ref<string | null>(null);
  const announcement = ref("");

  function announce(text: string): void {
    // The same words twice in a row are read again only if the region changes.
    announcement.value = "";
    void nextTick(() => {
      announcement.value = text;
    });
  }

  const detailsOpen = ref(false);
  const menuOpen = ref(false);

  // «Colocar»: what is being placed.
  const pick = shallowRef<SeatingPick | null>(null);
  const hoverSeatId = ref<string | null>(null);
  const trayOpen = ref(false);

  // «Proponer reparto» (the proposal itself is useSeatingRoom's).
  const proposalOpen = ref(false);
  const redoAll = ref(false);

  // The question when a placing does not simply fit.
  const confirm = shallowRef<SeatingPlacingQuestion | null>(null);

  return {
    focusedSeatId,
    selectedSeatId,
    announcement,
    announce,
    detailsOpen,
    menuOpen,
    pick,
    hoverSeatId,
    trayOpen,
    proposalOpen,
    redoAll,
    confirm,
  };
}

export type SeatingSelection = ReturnType<typeof useSeatingSelection>;
