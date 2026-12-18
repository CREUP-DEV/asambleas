import type { TabsItem } from "@nuxt/ui";
import type { SeatingPlanMode, SeatingPlanView } from "./-model";
import type { useSeatingLayoutEditor } from "./useSeatingLayoutEditor";
import type { SeatingSelection } from "./useSeatingSelection";

const VIEW_QUERY = "vista";
const LIST_QUERY = "lista";

/**
 * Sala's view («Cuentas» | «Asistentes») and «Lista», kept in the query, and
 * its mode («Ver», «Colocar», «Editar sala»): leaving «Editar sala» with
 * changes asks first (useLeaveGuard, which also guards leaving the page),
 * and changing the mode clears what the last one had selected or open.
 */
export function useSeatingView(options: {
  canEdit: Readonly<Ref<boolean>>;
  editor: ReturnType<typeof useSeatingLayoutEditor>;
  selection: SeatingSelection;
}) {
  const { t } = useI18n();
  const route = useRoute();
  const router = useRouter();
  const { canEdit, editor, selection } = options;

  function setQuery(key: string, value: string | undefined): void {
    void router.replace({ query: { ...route.query, [key]: value } });
  }

  const view = computed<SeatingPlanView>({
    get: () =>
      route.query[VIEW_QUERY] === "asistentes" ? "people" : "accounts",
    set: (value) =>
      setQuery(VIEW_QUERY, value === "people" ? "asistentes" : undefined),
  });
  const viewItems = computed<TabsItem[]>(() => [
    {
      value: "accounts",
      label: t("seating.view.accounts"),
      icon: "i-lucide-building-2",
    },
    {
      value: "people",
      label: t("seating.view.people"),
      icon: "i-lucide-users",
    },
  ]);

  const listWanted = computed({
    get: () => route.query[LIST_QUERY] === "1",
    set: (value: boolean) => setQuery(LIST_QUERY, value ? "1" : undefined),
  });

  /** Back to the plan from «Lista», once the route has changed. */
  function hideList() {
    return router.replace({
      query: { ...route.query, [LIST_QUERY]: undefined },
    });
  }

  const { confirmLeaving } = useLeaveGuard(
    () => editor.dirty.value,
    () => t("seating.edit.leaveQuestion"),
  );

  const modeState = ref<SeatingPlanMode>("view");
  /** Redraws the mode tabs when leaving «Editar sala» is called off. */
  const modeTabsKey = ref(0);
  const mode = computed<SeatingPlanMode>({
    get: () => (canEdit.value ? modeState.value : "view"),
    set: (value) => {
      if (value === modeState.value) return;
      if (modeState.value === "edit") {
        if (!confirmLeaving()) {
          modeTabsKey.value += 1;
          return;
        }
        editor.stop();
      }
      if (value === "edit") editor.start();
      modeState.value = value;
      selection.selectedSeatId.value = null;
      selection.detailsOpen.value = false;
      selection.menuOpen.value = false;
      selection.pick.value = null;
      selection.proposalOpen.value = false;
      selection.confirm.value = null;
    },
  });
  const modeItems = computed<TabsItem[]>(() => [
    { value: "view", label: t("seating.mode.view"), icon: "i-lucide-eye" },
    { value: "place", label: t("seating.mode.place"), icon: "i-lucide-hand" },
    {
      value: "edit",
      label: t("seating.mode.edit"),
      icon: "i-lucide-pencil-ruler",
    },
  ]);

  const placingMode = computed(() => mode.value === "place");
  /** «Lista» shows the room as text; never while editing it. */
  const listShown = computed(() => listWanted.value && mode.value !== "edit");

  return {
    view,
    viewItems,
    listWanted,
    hideList,
    mode,
    modeTabsKey,
    modeItems,
    placingMode,
    listShown,
  };
}
