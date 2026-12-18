import type { Ref } from "vue";
import type {
  AssemblyDto,
  ControlSheetDto,
  DocumentAmendmentsDto,
  DocumentSummaryDto,
  LiveStateDto,
} from "~~/shared/types/api";
import { positionsArePublic } from "~~/shared/utils/positions";
import type { useApi } from "~/composables/api/useApi";
import { mapInBatches } from "~/utils/batches";
import { downloadXlsx } from "~/utils/xlsxDownload";
import { useControlSheetExport } from "./-export";
import { buildAmendmentRows, type GeneralSheetRow } from "./-model";
import { awaitsPresenterAnswer } from "./-readers";

/** Amendment lists the export asks for at once. */
const EXPORT_BATCH_SIZE = 4;

/**
 * «Descargar en Excel» of the control sheet (user's decision of
 * 2026-11-21): `exporting` while the file is being made.
 */
export function useControlSheetExcel(options: {
  api: ReturnType<typeof useApi>;
  assembly: Readonly<Ref<AssemblyDto | null>>;
  assemblyLabel: (assembly: AssemblyDto) => string;
  apiBase: Readonly<Ref<string>>;
  sheet: Readonly<Ref<ControlSheetDto | null | undefined>>;
  live: Readonly<Ref<LiveStateDto | null>>;
  internal: Readonly<Ref<boolean>>;
  generalRows: Readonly<Ref<GeneralSheetRow[]>>;
  projectedAmendmentIds: Readonly<Ref<ReadonlySet<string>>>;
  documentOptions: Readonly<
    Ref<
      readonly (DocumentSummaryDto & {
        presenting: boolean;
      })[]
    >
  >;
}) {
  const { api, assembly, sheet } = options;
  const sheetExport = useControlSheetExport();
  const exporting = ref(false);

  /**
   * Downloads the sheet as an Excel workbook (user's decision of 2026-11-21):
   * «General» as it reads now, a sheet per document with amendments, with the
   * same rows «Enmiendas» shows, and «Votaciones registradas» when a vote has
   * ballots; without the history; who spoke, by acronym, only with a sheet
   * key. The sheet's own state (General, turns, presenter positions, treated
   * marks, what is projected) is read once, when the download starts (ASI-3),
   * so the live events that replace `sheet` while the lists arrive never leave
   * a turn in some sheets and not in others. The amendment lists, with each
   * amendment's state and deciding vote, are asked for after that moment,
   * EXPORT_BATCH_SIZE at a time, so they may already carry a vote recorded
   * during the download.
   */
  async function exportExcel(): Promise<void> {
    if (exporting.value || !assembly.value) return;
    exporting.value = true;
    try {
      // The moment the file says it was exported, and what it reads.
      const exportedAt = new Date();
      const snapshot = sheet.value;
      const general = options.generalRows.value;
      const projected = options.projectedAmendmentIds.value;
      const liveAmendmentId = options.live.value?.amendmentId ?? null;
      const withKey = options.internal.value;
      const label = options.assemblyLabel(assembly.value);
      const base = options.apiBase.value;
      const numbers = new Map(general.map((row) => [row.id, row.number]));
      const treatedIds = new Set(snapshot?.treated?.amendmentIds ?? []);
      const documents = await mapInBatches(
        [...options.documentOptions.value],
        EXPORT_BATCH_SIZE,
        async (document) => {
          const dto = await api.get<DocumentAmendmentsDto>(
            `${base}/documents/${encodeURIComponent(document.id)}/amendments`,
          );
          let rows = buildAmendmentRows(
            dto.amendments,
            projected,
            liveAmendmentId,
            snapshot?.amendmentRows ?? [],
            snapshot?.positions ?? [],
            snapshot?.turns ?? [],
            { byAnswer: true },
            treatedIds,
          );
          if (document.presenting) {
            rows = rows.map((row) => ({
              ...row,
              awaitsAnswer: awaitsPresenterAnswer(row, true),
            }));
          }
          return {
            title: document.title,
            number: numbers.get(document.agendaItemId) ?? null,
            rows,
            showPositions:
              withKey ||
              positionsArePublic(document) ||
              rows.some((row) => row.position !== null),
          };
        },
      );
      const input = {
        assemblyLabel: label,
        exportedAt,
        internal: withKey,
        general,
        documents,
      };
      await downloadXlsx(
        sheetExport.workbook(input),
        sheetExport.fileName(input),
      );
    } catch (error) {
      api.notifyError(error, "controlSheet.export.failed");
    } finally {
      exporting.value = false;
    }
  }

  return { exporting, exportExcel };
}
