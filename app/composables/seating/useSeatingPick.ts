import type { SeatingPlanDto } from "~~/shared/types/api";
import type { SeatingWalk } from "~~/shared/utils/seating/runs";
import type { SeatView, SeatingPlanPreview, SeatingPlanView } from "./-model";
import {
  applyPlacement,
  placementTarget,
  unseatPeople,
  type PlacementChoice,
  type PlacementTarget,
  type SeatingPick,
} from "./-placing";
import type { useSeatingPickText } from "./useSeatingPickText";
import type { useSeatingPlacing } from "./useSeatingPlacing";
import type { SeatingPlanRef, SeatingSelection } from "./useSeatingSelection";
import type { useSeatingWords } from "./useSeatingWords";

/**
 * «Colocar» in Sala: what is being placed (the pick), where it would land
 * under the pointer or the focus, landing it at once or after the question
 * when it does not simply fit («Intercambiar», «Desplazar»), and unseating.
 * Every change goes out as one assignments batch (useSeatingPlacing); the
 * pick and the question follow the room as live changes reach it.
 */
export function useSeatingPick(options: {
  plan: Readonly<Ref<SeatingPlanDto | undefined>>;
  walk: Readonly<Ref<SeatingWalk | null>>;
  seats: Readonly<Ref<SeatView[]>>;
  view: Readonly<Ref<SeatingPlanView>>;
  placingMode: Readonly<Ref<boolean>>;
  listShown: Readonly<Ref<boolean>>;
  planView: SeatingPlanRef;
  placing: ReturnType<typeof useSeatingPlacing>;
  words: ReturnType<typeof useSeatingWords>;
  text: ReturnType<typeof useSeatingPickText>;
  selection: SeatingSelection;
}) {
  const { t } = useI18n();
  const {
    plan,
    walk,
    seats,
    view,
    placingMode,
    listShown,
    planView,
    placing,
    words,
  } = options;
  const { pickText, statusOf, announceResult } = options.text;
  const {
    pick,
    hoverSeatId,
    focusedSeatId,
    trayOpen,
    detailsOpen,
    menuOpen,
    confirm,
    announce,
  } = options.selection;

  // People who left the plan (a live change) leave the pick; nobody left, no pick.
  watch(plan, (current) => {
    const active = pick.value;
    if (!active || !current) return;
    const known = new Set(current.people.map((person) => person.id));
    const kept = active.personIds.filter((id) => known.has(id));
    if (kept.length === active.personIds.length) return;
    pick.value = kept.length ? { ...active, personIds: kept } : null;
  });

  // A question about a placing names who it would move: when the room
  // changes under it so that the answer would move someone else, it closes.
  watch(plan, (current) => {
    const asked = confirm.value;
    if (!asked) return;
    const room = walk.value;
    const again =
      current && room
        ? placementTarget(room, current, asked.pick, asked.seatId, view.value)
        : null;
    const same =
      again !== null &&
      again.fits === asked.target.fits &&
      again.seatIds.join() === asked.target.seatIds.join() &&
      again.displaced.join() === asked.target.displaced.join();
    if (!same) confirm.value = null;
  });

  /** The seats of the people being moved, marked on the plan. */
  const pickSeatIds = computed(() => {
    const active = pick.value;
    if (!active || !plan.value) return [];
    const picked = new Set(active.personIds);
    return plan.value.assignments
      .filter((entry) => picked.has(entry.personId))
      .map((entry) => entry.seatId);
  });

  /** Where a keyboard pick starts: its own seat, else the first free one off the Mesa. */
  function firstFreeSeat(): string | null {
    const free = seats.value.filter((seat) => !seat.disabled && !seat.occupant);
    const offMesa = free.find(
      (seat) => walk.value?.seats.get(seat.id)?.zone !== "presiding",
    );
    return pickSeatIds.value[0] ?? offMesa?.id ?? free[0]?.id ?? null;
  }

  function startPick(next: SeatingPick, keyboard: boolean): void {
    pick.value = next;
    detailsOpen.value = false;
    menuOpen.value = false;
    trayOpen.value = false;
    // In «Lista» the plan is not on screen: each seat of the list offers
    // «Colocar aquí» instead.
    announce(
      t(listShown.value ? "seating.place.pickedList" : "seating.place.picked", {
        who: pickText(next),
      }),
    );
    if (keyboard && !listShown.value) {
      const seatId = firstFreeSeat();
      if (seatId) void nextTick(() => planView.value?.focusSeat(seatId));
    }
  }

  function cancelPick(): void {
    if (!pick.value) return;
    pick.value = null;
    announce(t("seating.place.cancelled"));
  }

  // «Esc para cancelar» from anywhere on the page (the tray, a button), not
  // only from the plan, which says it itself; never from a dialog, a menu or
  // a field, which Escape closes or clears.
  useEventListener(
    import.meta.client ? document : undefined,
    "keydown",
    (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !pick.value) {
        return;
      }
      const target = event.target as Element | null;
      if (
        target?.closest?.(
          '[role="dialog"], [role="menu"], [role="application"], input, textarea, select',
        )
      ) {
        return;
      }
      cancelPick();
    },
  );

  /** Where the pick would land: the seat under the pointer, else the focused one. */
  const target = computed<PlacementTarget | null>(() => {
    const seatId = hoverSeatId.value ?? focusedSeatId.value;
    if (!placingMode.value || !pick.value || !walk.value || !plan.value) {
      return null;
    }
    if (!seatId) return null;
    return placementTarget(
      walk.value,
      plan.value,
      pick.value,
      seatId,
      view.value,
    );
  });

  const preview = computed<SeatingPlanPreview | null>(() => {
    const value = target.value;
    if (!value || !plan.value) return null;
    const displaced = new Set(value.displaced);
    return {
      seatIds: value.seatIds,
      fits: value.fits,
      displacedSeatIds: plan.value.assignments
        .filter((entry) => displaced.has(entry.personId))
        .map((entry) => entry.seatId),
    };
  });

  const pickStatus = computed(() =>
    pick.value ? statusOf(pick.value, target.value) : "",
  );

  /** Sends a placing; true when it is done. */
  async function commit(
    value: SeatingPick,
    where: PlacementTarget,
    choice: PlacementChoice,
  ): Promise<boolean> {
    const current = plan.value;
    const room = walk.value;
    if (!current || !room) return false;
    const result = applyPlacement(
      room,
      current.assignments,
      value,
      where,
      choice,
    );
    const done = await placing.apply(result.assignments);
    // Refused or not, the question was about the room as it was.
    confirm.value = null;
    if (!done) return false;
    pick.value = null;
    announceResult(value, result, "placed");
    return true;
  }

  /** A pick landing on a seat: at once, or after asking. */
  function land(seatId: string): void {
    const active = pick.value;
    const current = plan.value;
    const room = walk.value;
    if (!active || !current || !room) return;
    const where = placementTarget(room, current, active, seatId, view.value);
    if (!where || where.seatIds.length === 0) return;
    if (where.swap || (where.fits && where.displaced.length === 0)) {
      void commit(active, where, "displace");
      return;
    }
    // «Intercambiar con…» asked for it already.
    if (active.swap && where.fits) {
      void commit(active, where, "swap");
      return;
    }
    confirm.value = { pick: active, target: where, seatId };
  }

  // The question when a placing does not simply fit.
  const confirmOpen = computed({
    get: () => confirm.value !== null,
    set: (open) => {
      if (!open) confirm.value = null;
    },
  });
  /** «Intercambiar» needs seats to give back: only when moving people seated. */
  const confirmCanSwap = computed(() => {
    const value = confirm.value;
    if (!value || !plan.value) return false;
    const picked = new Set(value.pick.personIds);
    return plan.value.assignments.some((entry) => picked.has(entry.personId));
  });
  const confirmSeats = computed(() =>
    confirm.value && walk.value
      ? words.seatsText(walk.value, confirm.value.target.seatIds)
      : "",
  );

  async function unseat(value: SeatingPick): Promise<void> {
    const current = plan.value;
    const room = walk.value;
    if (!current || !room) return;
    const result = unseatPeople(room, current.assignments, value.personIds);
    if (await placing.apply(result.assignments)) {
      if (
        pick.value &&
        pick.value.personIds.some((id) => value.personIds.includes(id))
      ) {
        pick.value = null;
      }
      announceResult(value, result, "unseated");
    }
  }

  return {
    pickSeatIds,
    startPick,
    cancelPick,
    preview,
    pickStatus,
    commit,
    land,
    confirmOpen,
    confirmCanSwap,
    confirmSeats,
    unseat,
  };
}
