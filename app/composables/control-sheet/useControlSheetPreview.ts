import type { Ref } from "vue";
import type { DocumentDto, DocumentSummaryDto } from "~~/shared/types/api";
import type { useApi } from "~/composables/api/useApi";
import { provideAmendmentLinks } from "~/composables/amendment/amendmentLinks";
import { keepLastGoodData, onlyForKey } from "~/composables/fetch/lastGoodData";
import { previewAmendmentRows, type AmendmentSheetRow } from "./-model";
import type { SheetAmendments } from "./-sheetView";

/**
 * «Vista previa» (user's decision of 2026-11-19): a document or an amendment
 * read in the live view's floating windows without leaving the sheet. Kept
 * by its own ids, never by the selected document, which following the
 * debate may switch while it is open; its full DocumentDto is fetched only
 * while one is open. Codes of other amendments in the notes open them in
 * this window too, the page's only preview (user's decisions of 2026-11-20).
 */
export function useControlSheetPreview(options: {
  api: ReturnType<typeof useApi>;
  apiBase: Readonly<Ref<string>>;
  sectionPath: (section?: string) => string;
  agendaDocuments: Readonly<Ref<DocumentSummaryDto[]>>;
  selectedDocument: Readonly<Ref<{ id: string } | null>>;
  amendmentsData: Readonly<Ref<SheetAmendments | null | undefined>>;
  amendmentRows: Readonly<Ref<AmendmentSheetRow[]>>;
  shownAmendments: Readonly<Ref<AmendmentSheetRow[]>>;
}) {
  const { api, apiBase, amendmentsData } = options;

  const previewDocumentId = ref<string | null>(null);
  const previewAmendment = ref<{
    documentId: string;
    amendmentId: string;
  } | null>(null);
  // Codes of other amendments in the notes open them in the preview window,
  // the page's only preview (user's decisions of 2026-11-20).
  provideAmendmentLinks({
    inWindow: true,
    get: (id) =>
      amendmentsData.value?.amendments.find((amendment) => amendment.id === id),
    baseOf: () => null,
    open: (id) => {
      const amendment = amendmentsData.value?.amendments.find(
        (item) => item.id === id,
      );
      if (!amendment) return;
      previewDocumentId.value = null;
      previewAmendment.value = {
        documentId: amendment.documentId,
        amendmentId: amendment.id,
      };
    },
  });

  const previewFetchId = computed(
    () => previewAmendment.value?.documentId ?? previewDocumentId.value,
  );
  const previewFetch = useAsyncData<DocumentDto | null>(
    computed(() => `control-sheet-preview:${previewFetchId.value ?? "none"}`),
    () => {
      const id = previewFetchId.value;
      return id
        ? api.get<DocumentDto>(
            `${apiBase.value}/documents/${encodeURIComponent(id)}`,
          )
        : Promise.resolve(null);
    },
    { default: () => null, lazy: true, server: false },
  );
  const { data: keptPreview } = keepLastGoodData(previewFetch, {
    resetOn: previewFetchId,
  });
  const previewDocument = onlyForKey(
    keptPreview,
    () => previewFetchId.value,
    (value) => value.id,
  );
  /**
   * The document asked for could not be loaded (a 404 too: hidden or
   * withdrawn meanwhile), and nothing of it is kept to show.
   */
  const previewFailed = computed(
    () =>
      previewFetchId.value !== null &&
      !previewDocument.value &&
      previewFetch.status.value === "error",
  );
  /** One is open and its document is not here yet, nor failed. */
  const previewLoading = computed(
    () =>
      previewFetchId.value !== null &&
      !previewDocument.value &&
      !previewFailed.value,
  );

  const previewDocumentOpen = computed({
    get: () => previewDocumentId.value !== null,
    set: (value) => {
      if (!value) previewDocumentId.value = null;
    },
  });
  const previewDocumentPath = computed(() => {
    const id = previewFetchId.value;
    const summary = id
      ? options.agendaDocuments.value.find((entry) => entry.id === id)
      : undefined;
    return summary
      ? options.sectionPath(`documentos/${encodeURIComponent(summary.slug)}`)
      : null;
  });

  function openDocumentPreview(document: { id: string }): void {
    previewAmendment.value = null;
    previewDocumentId.value = document.id;
  }

  function openAmendmentPreview(row: AmendmentSheetRow): void {
    previewDocumentId.value = null;
    previewAmendment.value = {
      documentId: row.amendment.documentId,
      amendmentId: row.amendment.id,
    };
  }

  /** The amendment shown; the window closes when its row leaves the list. */
  const previewAmendmentId = computed<string | null>({
    get: () => previewAmendment.value?.amendmentId ?? null,
    set: (id) => {
      const current = previewAmendment.value;
      previewAmendment.value =
        id && current ? { ...current, amendmentId: id } : null;
    },
  });
  /** Paged as the list shows them; their notes read every amendment. */
  const previewRows = computed(() =>
    previewAmendmentRows(options.shownAmendments.value),
  );
  // The window's rows are the selected document's: following the debate (or
  // the selector) onto another document, or its row leaving the list (a
  // filter, a deleted amendment), hides it, which never runs its `update:open`.
  // Forget it then, so it neither keeps fetching its document nor opens again
  // by itself when the row comes back.
  watch(
    () => options.selectedDocument.value?.id,
    (id) => {
      const current = previewAmendment.value;
      if (current && current.documentId !== id) previewAmendment.value = null;
    },
  );
  watch(previewRows, (rows) => {
    const current = previewAmendment.value;
    // Only over the document's own amendments, loaded: never the empty list
    // while another document's load.
    if (
      !current ||
      amendmentsData.value?.documentId !== current.documentId ||
      rows.some((row) => row.amendment.id === current.amendmentId)
    ) {
      return;
    }
    previewAmendment.value = null;
  });
  const previewNoteRows = computed(() =>
    previewAmendmentRows(options.amendmentRows.value),
  );

  return {
    previewDocumentId,
    previewAmendment,
    previewFetchId,
    previewFetch,
    previewDocument,
    previewFailed,
    previewLoading,
    previewDocumentOpen,
    previewDocumentPath,
    openDocumentPreview,
    openAmendmentPreview,
    previewAmendmentId,
    previewRows,
    previewNoteRows,
  };
}
