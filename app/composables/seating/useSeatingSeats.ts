import type { SeatingPlanDto } from "~~/shared/types/api";
import type { SeatingLayout } from "~~/shared/utils/seating/layout";
import type { SeatingWalk } from "~~/shared/utils/seating/runs";
import type { SeatView, SeatingPlanMode, SeatingPlanView } from "./-model";
import { assignSeat, unitAt } from "./-placing";
import type { useSeatingDetails } from "./useSeatingDetails";
import type { useSeatingLayoutActions } from "./useSeatingLayoutActions";
import type { useSeatingPick } from "./useSeatingPick";
import type { useSeatingPickText } from "./useSeatingPickText";
import type { useSeatingPlacing } from "./useSeatingPlacing";
import type { useSeatingProposal } from "./useSeatingProposal";
import type { useSeatingSearch } from "./useSeatingSearch";
import type { SeatingPlanRef, SeatingSelection } from "./useSeatingSelection";
import type { useSeatingTray } from "./useSeatingTray";

/**
 * Sala's seats: what a tap or Enter on one does in each mode (select it in
 * «Editar sala», land or start a pick in «Colocar», else its details),
 * Delete, the seat's menu for editors placing, Escape and a tap on the
 * floor, the seats marked as selected, and «Asignar…» from «Lista».
 */
export function useSeatingSeats(options: {
  plan: Readonly<Ref<SeatingPlanDto | undefined>>;
  walk: Readonly<Ref<SeatingWalk | null>>;
  layout: Readonly<Ref<SeatingLayout | null>>;
  seatById: Readonly<Ref<Map<string, SeatView>>>;
  view: Readonly<Ref<SeatingPlanView>>;
  mode: Readonly<Ref<SeatingPlanMode>>;
  placingMode: Readonly<Ref<boolean>>;
  canEdit: Readonly<Ref<boolean>>;
  /** «Proponer reparto»'s proposal, while one is shown. */
  proposal: Readonly<Ref<unknown>>;
  planView: SeatingPlanRef;
  placing: ReturnType<typeof useSeatingPlacing>;
  text: ReturnType<typeof useSeatingPickText>;
  details: ReturnType<typeof useSeatingDetails>;
  picking: ReturnType<typeof useSeatingPick>;
  search: Pick<
    ReturnType<typeof useSeatingSearch>,
    "searching" | "clearSearch"
  >;
  proposalActions: Pick<
    ReturnType<typeof useSeatingProposal>,
    "discardProposal"
  >;
  tray: Pick<ReturnType<typeof useSeatingTray>, "setNeedsSeat">;
  layoutActions: Pick<
    ReturnType<typeof useSeatingLayoutActions>,
    "onRemoveChair"
  >;
  selection: SeatingSelection;
}) {
  const { t } = useI18n();
  const {
    plan,
    walk,
    layout,
    seatById,
    view,
    mode,
    placingMode,
    canEdit,
    proposal,
    planView,
    placing,
  } = options;
  const { seatAriaLabel, pickText, announceResult } = options.text;
  const { detailsSeatId, refocusSeat, openDetails } = options.details;
  const { pickSeatIds, startPick, cancelPick, land, unseat } = options.picking;
  const { searching, clearSearch } = options.search;
  const { discardProposal } = options.proposalActions;
  const { setNeedsSeat } = options.tray;
  const { onRemoveChair } = options.layoutActions;
  const { selectedSeatId, detailsOpen, menuOpen, pick, confirm, proposalOpen } =
    options.selection;

  function onSeatActivate(seatId: string, element: Element): void {
    if (mode.value === "edit") {
      // Escape or a tap on the floor lets it go.
      selectedSeatId.value = seatId;
      return;
    }
    if (placingMode.value && !proposal.value && plan.value && walk.value) {
      if (pick.value) {
        land(seatId);
        return;
      }
      const unit = unitAt(walk.value, plan.value, seatId, view.value);
      if (unit) {
        startPick(unit, false);
        return;
      }
    }
    openDetails(seatId, element);
  }

  function onDelete(seatId: string): void {
    if (mode.value === "edit") {
      if (layout.value?.chairs.some((chair) => chair.id === seatId)) {
        onRemoveChair(seatId);
      }
      return;
    }
    if (!placingMode.value || proposal.value || !plan.value || !walk.value) {
      return;
    }
    const unit = unitAt(walk.value, plan.value, seatId, view.value);
    if (unit) void unseat(unit);
  }

  const menuSeatId = ref<string | null>(null);
  const menuAnchor = shallowRef<Element | null>(null);
  const menuSeat = computed(() =>
    menuSeatId.value ? (seatById.value.get(menuSeatId.value) ?? null) : null,
  );

  watch(menuSeat, (seat) => {
    if (!seat) menuOpen.value = false;
  });
  watch(menuOpen, (open) => {
    if (!open) refocusSeat(menuSeatId.value);
  });

  /** Only editors placing get the seat menu: the others keep the browser's. */
  const seatMenuOn = computed(
    () => canEdit.value && placingMode.value && !proposal.value,
  );

  function onSeatMenu(seatId: string, element: Element): void {
    detailsOpen.value = false;
    menuSeatId.value = seatId;
    menuAnchor.value = element;
    menuOpen.value = true;
  }

  const menuTitle = computed(() =>
    menuSeat.value ? seatAriaLabel(menuSeat.value) : "",
  );
  const menuItems = computed(() => {
    const seat = menuSeat.value;
    if (!seat) return [];
    const items: {
      key: string;
      label: string;
      icon: string;
      danger?: boolean;
    }[] = [];
    if (seat.occupant) {
      items.push(
        { key: "move", label: t("seating.menu.move"), icon: "i-lucide-move" },
        {
          key: "swap",
          label: t("seating.menu.swap"),
          icon: "i-lucide-arrow-left-right",
        },
        {
          key: "unseat",
          label: t("seating.menu.unseat"),
          icon: "i-lucide-log-out",
        },
        {
          key: "noSeat",
          label: t("seating.menu.noSeat"),
          icon: "i-lucide-armchair",
        },
      );
    } else if (pick.value && !seat.disabled) {
      items.push({
        key: "here",
        label: t("seating.menu.placeHere", { who: pickText(pick.value) }),
        icon: "i-lucide-arrow-down-to-dot",
      });
    }
    items.push({
      key: "details",
      label: t("seating.menu.details"),
      icon: "i-lucide-info",
    });
    return items;
  });

  function onMenuSelect(key: string): void {
    const seat = menuSeat.value;
    const element = menuAnchor.value;
    menuOpen.value = false;
    if (!seat || !plan.value || !walk.value) return;
    const unit = unitAt(walk.value, plan.value, seat.id, view.value);
    // The menu goes away with the focus in it: the seat takes it back.
    if (key !== "details") {
      planView.value?.seatElement(seat.id)?.focus({ preventScroll: true });
    }
    switch (key) {
      case "move":
        if (unit) startPick(unit, false);
        return;
      case "swap":
        if (unit) startPick({ ...unit, swap: true }, false);
        return;
      case "unseat":
        if (unit) void unseat(unit);
        return;
      case "noSeat":
        if (seat.occupant) void setNeedsSeat(seat.occupant.person, false);
        return;
      case "here":
        land(seat.id);
        return;
      default:
        if (element) openDetails(seat.id, element);
    }
  }

  function onCancel(): void {
    if (confirm.value) confirm.value = null;
    else if (menuOpen.value) menuOpen.value = false;
    else if (detailsOpen.value) detailsOpen.value = false;
    else if (pick.value) cancelPick();
    else if (proposalOpen.value) discardProposal();
    else if (selectedSeatId.value) selectedSeatId.value = null;
    else if (searching.value) clearSearch();
  }

  function onFloorTap(): void {
    detailsOpen.value = false;
    menuOpen.value = false;
    if (mode.value === "edit") selectedSeatId.value = null;
  }

  const selectedSeatIds = computed(() => {
    if (mode.value === "edit") {
      return selectedSeatId.value ? [selectedSeatId.value] : [];
    }
    if (pick.value) return pickSeatIds.value;
    return detailsOpen.value && detailsSeatId.value
      ? [detailsSeatId.value]
      : [];
  });

  // «Lista»: «Asignar…».
  const assignSeatId = ref<string | null>(null);
  const assignOpen = computed({
    get: () => assignSeatId.value !== null,
    set: (open) => {
      if (!open) assignSeatId.value = null;
    },
  });
  const assignCurrent = computed(() =>
    assignSeatId.value
      ? (plan.value?.assignments.find(
          (entry) => entry.seatId === assignSeatId.value,
        )?.personId ?? null)
      : null,
  );

  async function onAssign(personId: string | null): Promise<void> {
    const seatId = assignSeatId.value;
    const current = plan.value;
    const room = walk.value;
    assignSeatId.value = null;
    if (!seatId || !current || !room) return;
    const result = assignSeat(room, current.assignments, seatId, personId);
    if (!(await placing.apply(result.assignments))) return;
    const groupOf = new Map(current.people.map((p) => [p.id, p.groupId]));
    if (personId) {
      announceResult(
        {
          groupId: groupOf.get(personId) ?? "",
          personIds: [personId],
          swap: false,
        },
        result,
        "placed",
      );
    } else if (result.unseated.length) {
      announceResult(
        {
          groupId: groupOf.get(result.unseated[0]!) ?? "",
          personIds: result.unseated,
          swap: false,
        },
        result,
        "unseated",
      );
    }
  }

  return {
    onSeatActivate,
    onDelete,
    menuAnchor,
    menuSeat,
    seatMenuOn,
    onSeatMenu,
    menuTitle,
    menuItems,
    onMenuSelect,
    onCancel,
    onFloorTap,
    selectedSeatIds,
    assignSeatId,
    assignOpen,
    assignCurrent,
    onAssign,
  };
}
