import type { SeatingPlanDto } from "~~/shared/types/api";
import type { SeatingWalk } from "~~/shared/utils/seating/runs";
import type { SeatView, SeatingPlanView } from "./-model";
import {
  placementTarget,
  type PlacementResult,
  type PlacementTarget,
  type SeatingPick,
} from "./-placing";
import type { SeatingSelection } from "./useSeatingSelection";
import type { useSeatingWords } from "./useSeatingWords";

/**
 * What Sala says about a pick in words, never by colour alone: who it is,
 * how it would land on a seat, each seat's name with that status while
 * placing, and the live region's sentence once a placing is done.
 */
export function useSeatingPickText(options: {
  plan: Readonly<Ref<SeatingPlanDto | undefined>>;
  walk: Readonly<Ref<SeatingWalk | null>>;
  view: Readonly<Ref<SeatingPlanView>>;
  words: ReturnType<typeof useSeatingWords>;
  selection: SeatingSelection;
}) {
  const { t } = useI18n();
  const { plan, walk, view, words } = options;
  const { pick, focusedSeatId, announce } = options.selection;

  function pickText(value: SeatingPick): string {
    return plan.value ? words.pickText(value, plan.value) : "";
  }

  /** «UMA (2) y Ana Pérez, UGR»: who a placing would move. */
  function peopleText(personIds: readonly string[]): string {
    const current = plan.value;
    if (!current) return "";
    const groupOf = new Map(current.people.map((p) => [p.id, p.groupId]));
    const byGroup = new Map<string, string[]>();
    for (const id of personIds) {
      const groupId = groupOf.get(id) ?? "";
      byGroup.set(groupId, [...(byGroup.get(groupId) ?? []), id]);
    }
    return words.listText(
      [...byGroup].map(([groupId, ids]) =>
        words.pickText({ groupId, personIds: ids, swap: false }, current),
      ),
    );
  }

  /** How a pick would land on a seat, in words: never by colour alone. */
  function statusOf(
    active: SeatingPick,
    value: PlacementTarget | null,
  ): string {
    if (!value) return t("seating.place.chooseSeat");
    if (value.swap) {
      return t("seating.place.previewSwap", {
        who: peopleText(value.displaced),
      });
    }
    if (value.displaced.length > 0) {
      return t("seating.place.previewOccupied", {
        who: peopleText(value.displaced),
      });
    }
    if (!value.fits) {
      return t("seating.place.previewShort", {
        fit: value.seatIds.length,
        count: active.personIds.length,
      });
    }
    return t("seating.place.previewFits");
  }

  function seatAriaLabel(seat: SeatView): string {
    if (!walk.value) return "";
    const label = words.seatAriaLabel(walk.value, seat);
    // While placing, the seat with the focus also says how the pick lands
    // there («Solo caben 2 de 3»), as the overlay shows it.
    if (pick.value && seat.id === focusedSeatId.value && plan.value) {
      const where = placementTarget(
        walk.value,
        plan.value,
        pick.value,
        seat.id,
        view.value,
      );
      return `${label}. ${statusOf(pick.value, where)}`;
    }
    return label;
  }

  /** What the live region says once a placing is done. */
  function announceResult(
    value: SeatingPick,
    result: PlacementResult,
    verb: "placed" | "unseated",
  ): void {
    const room = walk.value;
    if (!room) return;
    const parts: string[] = [];
    if (verb === "unseated") {
      parts.push(t("seating.announce.unseated", { who: pickText(value) }));
    } else {
      parts.push(
        t("seating.announce.placed", {
          who: pickText(value),
          seats: words.seatsText(
            room,
            result.placed.map((entry) => entry.seatId),
          ),
        }),
      );
      const left = value.personIds.length - result.placed.length;
      if (left > 0) {
        parts.push(t("seating.announce.notPlaced", { count: left }, left));
      }
      if (result.moved.length > 0) {
        parts.push(
          t("seating.announce.moved", {
            who: peopleText(result.moved.map((entry) => entry.personId)),
            seats: words.seatsText(
              room,
              result.moved.map((entry) => entry.seatId),
            ),
          }),
        );
      }
    }
    const unseated = result.unseated.filter(
      (id) => !value.personIds.includes(id),
    );
    if (unseated.length > 0) {
      parts.push(
        t("seating.announce.othersUnseated", { who: peopleText(unseated) }),
      );
    }
    announce(parts.join(" "));
  }

  return { pickText, peopleText, statusOf, seatAriaLabel, announceResult };
}
