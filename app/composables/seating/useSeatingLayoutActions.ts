import type { SeatingPlanDto } from "~~/shared/types/api";
import type {
  SeatingLayout,
  SeatingTemplate,
} from "~~/shared/utils/seating/layout";
import type { SeatingPlanMode } from "./-model";
import type { useSeatingLayoutEditor } from "./useSeatingLayoutEditor";
import type { SeatingPlanRef, SeatingSelection } from "./useSeatingSelection";
import type { useSeatingWords } from "./useSeatingWords";

/**
 * What Sala does around the draft of «Editar sala» (useSeatingLayoutEditor
 * keeps the draft): regenerating it, adding, removing and moving chairs,
 * saving (and the question when a save would take seats from people), and
 * the first room made from the template gallery.
 */
export function useSeatingLayoutActions(options: {
  plan: Readonly<Ref<SeatingPlanDto | undefined>>;
  mode: Readonly<Ref<SeatingPlanMode>>;
  editor: ReturnType<typeof useSeatingLayoutEditor>;
  words: ReturnType<typeof useSeatingWords>;
  planView: SeatingPlanRef;
  /** Reads the plan again (useSeatingPlan's `refresh`). */
  refresh: () => void;
  selection: SeatingSelection;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const { plan, mode, editor, words, planView, refresh } = options;
  const { selectedSeatId, announcement } = options.selection;

  function fitSoon(): void {
    void nextTick(() => planView.value?.fit());
  }

  function onRegenerate(template: SeatingTemplate): void {
    editor.regenerate(template);
    selectedSeatId.value = null;
    fitSoon();
  }

  function onAddChair(): void {
    const near = planView.value?.middleOfView() ?? { x: 0, y: 0 };
    const id = editor.addChair(near);
    if (!id) return;
    selectedSeatId.value = id;
    announcement.value = t("seating.edit.chairAdded");
    void nextTick(() => planView.value?.focusSeat(id));
  }

  function onRemoveChair(id: string): void {
    editor.removeChair(id);
    if (selectedSeatId.value === id) selectedSeatId.value = null;
    announcement.value = t("seating.edit.chairRemoved");
  }

  function onChairMove(id: string, point: { x: number; y: number }): void {
    if (mode.value !== "edit") return;
    editor.moveChair(id, point);
    selectedSeatId.value = id;
  }

  function savedToast(released: number): void {
    toast.add({
      title: t("seating.edit.saved"),
      description:
        released > 0
          ? t("seating.edit.released", { count: released }, released)
          : undefined,
      color: "success",
      icon: "i-lucide-check",
    });
  }

  async function onSave(releaseSeats = false): Promise<void> {
    const { outcome, released } = await editor.save(releaseSeats);
    if (outcome === "saved") savedToast(released);
    else if (outcome === "occupied" && releaseSeats) {
      // Someone was seated there after the list was shown: it shows again.
      toast.add({
        id: "seating-occupied-changed",
        title: t("seating.edit.occupiedChanged"),
        color: "warning",
        icon: "i-lucide-refresh-ccw",
      });
    }
  }

  /** The people a save would send back to the tray, named. */
  const occupiedPeople = computed(() => {
    const list = editor.occupied.value ?? [];
    const people = new Map((plan.value?.people ?? []).map((p) => [p.id, p]));
    const groups = new Map((plan.value?.groups ?? []).map((g) => [g.id, g]));
    return list.map((entry) => {
      const person = people.get(entry.personId);
      const group = person ? groups.get(person.groupId) : undefined;
      return {
        seatId: entry.seatId,
        text: person
          ? [group?.acronym, words.personLabel(person)]
              .filter(Boolean)
              .join(", ")
          : t("seating.person.unnamed"),
      };
    });
  });
  const occupiedOpen = computed({
    get: () => (editor.occupied.value?.length ?? 0) > 0,
    set: (open) => {
      if (!open) editor.cancelRelease();
    },
  });

  // First time: the gallery.
  async function onCreate(created: SeatingLayout): Promise<void> {
    const { outcome } = await editor.save(false, created);
    if (outcome === "saved") {
      savedToast(0);
    } else if (outcome === "stale") {
      toast.add({
        title: t("seating.gallery.taken"),
        color: "warning",
        icon: "i-lucide-refresh-ccw",
      });
      refresh();
    }
  }

  return {
    onRegenerate,
    onAddChair,
    onRemoveChair,
    onChairMove,
    onSave,
    occupiedPeople,
    occupiedOpen,
    onCreate,
  };
}
