import type { Ref } from "vue";
import type {
  ControlSheetAmendmentBody,
  ControlSheetAmendmentRowDto,
  ControlSheetItemBody,
  ControlSheetItemRowDto,
} from "~~/shared/types/api";
import type { RowPanelTarget } from "~/components/control-sheet/RowPanel.vue";
import type { useApi } from "~/composables/api/useApi";
import {
  amendmentTreatedControl,
  itemTreatedControl,
  staleSheetRow,
  type TreatedControl,
} from "./-model";
import type { SheetPanelSubject } from "./-sheetView";

/**
 * Marking «Tratado», from the panel or a list's box: the new value shows at
 * once, a second change of the same row waits for the answer, and a 409
 * `control_sheet_stale` puts the row as it is now in place.
 */
export function useControlSheetTreated(options: {
  api: ReturnType<typeof useApi>;
  toast: ReturnType<typeof useToast>;
  apiBase: Readonly<Ref<string>>;
  canModerate: Readonly<Ref<boolean>>;
  panelSubject: Readonly<Ref<SheetPanelSubject | null>>;
  panelTarget: Readonly<Ref<RowPanelTarget | null>>;
  onItemSaved: (row: ControlSheetItemRowDto) => void;
  onAmendmentSaved: (row: ControlSheetAmendmentRowDto) => void;
}) {
  const { api, toast } = options;
  const { t } = useI18n();

  /**
   * The marks on their way, by item or amendment id (cuids never collide):
   * the panel's switch and the list's box show the new value at once, and a
   * second change of that row waits for the answer, so two changes never
   * send the same token and read their own write as someone else's.
   */
  const treatedPending = ref<Record<string, boolean>>({});

  async function saveTreated(
    kind: "item" | "amendment",
    id: string,
    control: TreatedControl,
    value: boolean,
  ): Promise<void> {
    if (!options.canModerate.value || control.lock) return;
    if (value === control.treated || id in treatedPending.value) return;
    treatedPending.value = { ...treatedPending.value, [id]: value };
    const body: ControlSheetItemBody | ControlSheetAmendmentBody = {
      treated: { value, updatedAt: control.token },
    };
    const segment = kind === "item" ? "items" : "amendments";
    const apply = (row: ControlSheetItemRowDto | ControlSheetAmendmentRowDto) =>
      kind === "item"
        ? options.onItemSaved(row as ControlSheetItemRowDto)
        : options.onAmendmentSaved(row as ControlSheetAmendmentRowDto);
    try {
      apply(
        await api.send<ControlSheetItemRowDto | ControlSheetAmendmentRowDto>(
          `${options.apiBase.value}/control-sheet/${segment}/${encodeURIComponent(id)}`,
          { method: "PATCH", body: { ...body } },
        ),
      );
    } catch (error) {
      const row = staleSheetRow<
        ControlSheetItemRowDto | ControlSheetAmendmentRowDto
      >(error);
      if (row) {
        apply(row);
        toast.add({
          title: t("controlSheet.panel.stale"),
          color: "warning",
          icon: "i-lucide-refresh-ccw",
        });
      } else {
        api.notifyError(error, "controlSheet.panel.saveFailed");
      }
    } finally {
      const { [id]: _done, ...rest } = treatedPending.value;
      treatedPending.value = rest;
    }
  }

  /** The mark on its way for the panel's row, if any. */
  const panelTreatedPending = computed(() => {
    const subject = options.panelSubject.value;
    return subject ? treatedPending.value[subject.id] : undefined;
  });

  function onPanelTreated(value: boolean): void {
    const target = options.panelTarget.value;
    if (!target) return;
    if (target.kind === "item") {
      void saveTreated(
        "item",
        target.row.id,
        itemTreatedControl(target.row),
        value,
      );
    } else {
      void saveTreated(
        "amendment",
        target.row.amendment.id,
        amendmentTreatedControl(target.row),
        value,
      );
    }
  }

  return { treatedPending, panelTreatedPending, onPanelTreated };
}
