import type { AssemblyDto, SeatingPlanDto } from "~~/shared/types/api";
import type { SeatingLayout } from "~~/shared/utils/seating/layout";
import { seatingCounts, seatingLegend } from "~~/shared/utils/seating/groups";
import {
  assignmentOps,
  proposeSeating,
} from "~~/shared/utils/seating/proposal";
import { seatingWalk } from "~~/shared/utils/seating/runs";
import { seatingWarnings } from "~~/shared/utils/seating/warnings";
import { seatViews, type SeatView, type SeatingPlanMode } from "./-model";
import { trayGroups } from "./-placing";
import type { useSeatingLayoutEditor } from "./useSeatingLayoutEditor";
import type { SeatingSelection } from "./useSeatingSelection";

/**
 * The room Sala draws: the draft while editing, the saved one otherwise,
 * its seats with their occupants (or a proposal's, while «Proponer reparto»
 * is open), and what the header, the legend, the tray and the warnings
 * read from it. Only derived state.
 */
export function useSeatingRoom(options: {
  plan: Readonly<Ref<SeatingPlanDto | undefined>>;
  assembly: Readonly<Ref<AssemblyDto | null>>;
  editor: ReturnType<typeof useSeatingLayoutEditor>;
  mode: Readonly<Ref<SeatingPlanMode>>;
  placingMode: Readonly<Ref<boolean>>;
  selection: SeatingSelection;
}) {
  const { plan, assembly, editor, mode, placingMode } = options;
  const { proposalOpen, redoAll } = options.selection;

  const layout = computed<SeatingLayout | null>(() =>
    mode.value === "edit" && editor.draft.value
      ? editor.draft.value
      : (plan.value?.layout ?? null),
  );
  const walk = computed(() =>
    layout.value ? seatingWalk(layout.value) : null,
  );

  // «Proponer reparto»: worked out again whenever the room changes, so what
  // is applied is always a proposal over the room as it is now.
  const proposal = computed(() => {
    const current = plan.value;
    if (
      !proposalOpen.value ||
      !placingMode.value ||
      !current?.layout ||
      !assembly.value
    ) {
      return null;
    }
    return proposeSeating({
      layout: current.layout,
      groups: current.groups,
      people: current.people,
      assignments: current.assignments,
      assemblyType: assembly.value.type,
      mode: redoAll.value ? "redoAll" : "fillEmpty",
    });
  });
  const proposalChanges = computed(() =>
    proposal.value && plan.value
      ? assignmentOps(plan.value.assignments, proposal.value.assignments).length
      : 0,
  );

  const seats = computed<SeatView[]>(() => {
    const current = plan.value;
    if (!layout.value || !walk.value || !current) return [];
    return seatViews(
      layout.value,
      walk.value,
      proposal.value
        ? { ...current, assignments: proposal.value.assignments }
        : current,
    );
  });
  const seatById = computed(
    () => new Map(seats.value.map((seat) => [seat.id, seat])),
  );

  const counts = computed(() =>
    plan.value
      ? seatingCounts(
          plan.value.groups,
          plan.value.people,
          plan.value.assignments,
        )
      : null,
  );
  const legend = computed(() =>
    plan.value
      ? seatingLegend(
          plan.value.groups,
          plan.value.people,
          plan.value.assignments,
        )
      : [],
  );
  const tray = computed(() => (plan.value ? trayGroups(plan.value) : []));
  const warnings = computed(() =>
    plan.value?.layout
      ? seatingWarnings({
          layout: plan.value.layout,
          groups: plan.value.groups,
          people: plan.value.people,
          assignments: plan.value.assignments,
        })
      : [],
  );

  return {
    layout,
    walk,
    proposal,
    proposalChanges,
    seats,
    seatById,
    counts,
    legend,
    tray,
    warnings,
  };
}
