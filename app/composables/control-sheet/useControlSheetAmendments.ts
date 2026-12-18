import type { Ref } from "vue";
import type {
  AgendaItemDto,
  ControlSheetDto,
  DocumentAmendmentsDto,
  DocumentSummaryDto,
  LiveStateDto,
} from "~~/shared/types/api";
import type { useApi } from "~/composables/api/useApi";
import { keepLastGoodData, onlyForKey } from "~/composables/fetch/lastGoodData";
import { buildAmendmentRows, buildGeneralRows } from "./-model";
import { awaitsPresenterAnswer } from "./-readers";
import type { SheetAmendments } from "./-sheetView";

/**
 * The rows of the control sheet: «General», from the agenda and the
 * sheet's answer, and «Enmiendas», the amendments of the chosen document
 * (read for it alone, the last good list kept through a failed read), with
 * what waits for the reader's answer and «Mis enmiendas» (UXM-13).
 */
export function useControlSheetAmendments(options: {
  api: ReturnType<typeof useApi>;
  apiBase: Readonly<Ref<string>>;
  selectedDocument: Readonly<
    Ref<{ id: string; presenting: boolean } | null | undefined>
  >;
  items: Readonly<Ref<AgendaItemDto[]>>;
  agendaDocuments: Readonly<Ref<DocumentSummaryDto[]>>;
  sheet: Readonly<Ref<ControlSheetDto | null | undefined>>;
  live: Readonly<Ref<LiveStateDto | null>>;
  projectedAmendmentIds: Readonly<Ref<ReadonlySet<string>>>;
  /** The reader's member: «Mis enmiendas» filters by it (UXM-13). */
  ownMemberId: Readonly<Ref<string | null>>;
}) {
  const { api, apiBase, selectedDocument, sheet, live } = options;

  const amendmentsUrl = computed(() =>
    selectedDocument.value
      ? `${apiBase.value}/documents/${encodeURIComponent(selectedDocument.value.id)}/amendments`
      : null,
  );
  const amendmentsFetch = useAsyncData<SheetAmendments | null>(
    computed(() => `control-sheet-amendments:${amendmentsUrl.value ?? "none"}`),
    async () => {
      const documentId = selectedDocument.value?.id;
      if (!amendmentsUrl.value || !documentId) return null;
      const dto = await api.get<DocumentAmendmentsDto>(amendmentsUrl.value);
      return { ...dto, documentId };
    },
    { default: () => null, lazy: true },
  );
  const { data: keptAmendments } = keepLastGoodData(amendmentsFetch, {
    resetOn: amendmentsUrl,
  });
  // Nuxt seeds a new key with the previous key's data until it lands: only
  // the chosen document's amendments are ever shown under it.
  const amendmentsData = onlyForKey(
    keptAmendments,
    () => selectedDocument.value?.id,
    (value) => value.documentId,
  );

  const generalRows = computed(() =>
    buildGeneralRows(
      options.items.value,
      options.agendaDocuments.value,
      sheet.value ?? null,
      live.value?.agendaItemId ?? null,
    ),
  );
  /**
   * The reader presents the chosen document (ControlSheetDocumentDto
   * .presenting): what waits for its answer is marked (awaitsAnswer).
   */
  const presentingSelected = computed(
    () => selectedDocument.value?.presenting ?? false,
  );
  /** The reader presents a document of the sheet: «Mis documentos». */
  const presentsAny = computed(
    () =>
      sheet.value?.documents.some((document) => document.presenting) ?? false,
  );
  const amendmentRows = computed(() => {
    const rows = buildAmendmentRows(
      amendmentsData.value?.amendments ?? [],
      options.projectedAmendmentIds.value,
      live.value?.amendmentId ?? null,
      sheet.value?.amendmentRows ?? [],
      sheet.value?.positions ?? [],
      sheet.value?.turns ?? [],
      // The console's order, by answer whether public or not yet.
      { byAnswer: true },
      new Set(sheet.value?.treated?.amendmentIds ?? []),
    );
    const memberId = options.ownMemberId.value;
    const presenting = presentingSelected.value;
    if (!presenting && memberId === null) return rows;
    return rows.map((row) => ({
      ...row,
      ...(presenting ? { awaitsAnswer: awaitsPresenterAnswer(row, true) } : {}),
      // «Mis enmiendas» (UXM-13).
      own:
        memberId !== null &&
        row.amendment.authors.some((author) => author.id === memberId),
    }));
  });

  return {
    amendmentsUrl,
    amendmentsFetch,
    keptAmendments,
    amendmentsData,
    generalRows,
    presentingSelected,
    presentsAny,
    amendmentRows,
  };
}
