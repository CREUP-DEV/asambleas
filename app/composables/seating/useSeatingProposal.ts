import { SEATING_SEAT_DIAMETER } from "~~/shared/utils/seating/layout";
import type { proposeSeating } from "~~/shared/utils/seating/proposal";
import { SEATING_COLOUR_STYLES, type SeatView } from "./-model";
import type { useSeatingPlacing } from "./useSeatingPlacing";
import type { SeatingSelection } from "./useSeatingSelection";

/** The radius of a proposal's ghost ring around a seat. */
const GHOST_RADIUS = SEATING_SEAT_DIAMETER / 2 + 5;

/**
 * «Proponer reparto» in Sala: opening it (which drops the pick and the
 * question), discarding it, applying it as one assignments batch, and its
 * new seats drawn as a ghost over the plan. The proposal itself is
 * useSeatingRoom's.
 */
export function useSeatingProposal(options: {
  proposal: Readonly<Ref<ReturnType<typeof proposeSeating> | null>>;
  seatById: Readonly<Ref<Map<string, SeatView>>>;
  placing: ReturnType<typeof useSeatingPlacing>;
  selection: SeatingSelection;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const { proposal, seatById, placing } = options;
  const { pick, confirm, trayOpen, redoAll, proposalOpen, announce } =
    options.selection;

  function openProposal(): void {
    pick.value = null;
    confirm.value = null;
    trayOpen.value = false;
    redoAll.value = false;
    proposalOpen.value = true;
    announce(t("seating.proposal.opened"));
  }

  function discardProposal(): void {
    proposalOpen.value = false;
    announce(t("seating.proposal.discarded"));
  }

  async function applyProposal(): Promise<void> {
    const value = proposal.value;
    if (!value) return;
    const placed = value.placed.length;
    if (await placing.apply(value.assignments)) {
      proposalOpen.value = false;
      toast.add({
        title: t("seating.proposal.applied", { count: placed }, placed),
        color: "success",
        icon: "i-lucide-check",
      });
    }
  }

  /** The proposal's new seats, drawn as a ghost over the plan. */
  const ghosts = computed(() => {
    const value = proposal.value;
    if (!value) return [];
    return value.placed.flatMap((entry) => {
      const seat = seatById.value.get(entry.seatId);
      if (!seat) return [];
      return [
        {
          id: seat.id,
          x: seat.x,
          y: seat.y,
          ring: SEATING_COLOUR_STYLES[seat.occupant?.colour ?? "neutral"].ring,
        },
      ];
    });
  });

  return {
    openProposal,
    discardProposal,
    applyProposal,
    ghosts,
    GHOST_RADIUS,
  };
}
