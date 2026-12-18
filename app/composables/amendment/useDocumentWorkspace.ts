import type { Block } from "~~/shared/types/content";
import { errorStatus } from "../api/useApi";
import { useCurrentAssembly } from "../assembly/useCurrentAssembly";
import { amendmentsApi, assemblyApi } from "../document/-apiPaths";
import { documentPagePath } from "../document/documentLinks";
import { useDocument } from "../document/useDocument";
import { useDocumentHandover } from "./documentHandover";
import { useDocumentAmendments } from "./useDocumentAmendments";

/**
 * Data of the document workspace and the consolidated text page, inside the
 * assembly hub: the hub's assembly, the document of the `[document]` route
 * param (useDocument), its frozen base text and its amendments. Everything
 * stays fresh through the hub's single live stream.
 *
 * A failed refresh keeps the last good assembly and document (the hub and
 * useDocument both keep them), so `!document || !assembly` only holds
 * before the first load or when the document is gone: a composer or dialog
 * open on the page is never unmounted by a network blip.
 */
export function useDocumentWorkspace() {
  const route = useRoute();
  const hub = useCurrentAssembly();

  const assemblyParam = computed(() => String(route.params.assembly ?? ""));
  const documentParam = computed(() => String(route.params.document ?? ""));

  // Coming from Directo (or another page holding this document, still
  // mounted while this one loads): its document and amendments are shown
  // at once instead of downloaded again (documentHandover), while the live
  // stream is connected. The live handlers below subscribe in this same
  // run, so every event after it is theirs to follow.
  const handover = useDocumentHandover(hub.live);
  const handed = handover.find(hub.assembly.value?.id, documentParam.value);

  const documentFetch = useDocument(assemblyParam, documentParam, {
    seed: handed?.document,
  });
  const {
    document,
    pending: documentPending,
    error: documentError,
    stale: documentStale,
    refresh: refreshDocument,
  } = documentFetch;

  // Names the document in the breadcrumb row, from the DTO loaded above.
  useDocumentBreadcrumb(document, documentError);

  /** The frozen base the amendments anchor to (empty until publication). */
  const base = computed<Block[]>(
    () => document.value?.baseVersion?.blocks ?? [],
  );

  const amendments = useDocumentAmendments({
    // Route params keep the fetch key stable between SSR and hydration.
    assembly: assemblyParam,
    document: documentParam,
    assemblyId: () => hub.assembly.value?.id,
    documentId: () => document.value?.id,
    // Grouped by the main presenter's answers as the reader gets them.
    byAnswer: () => true,
    // The room reads it: a vote or an answer reads only what it changed.
    partialLive: true,
    seed: handed?.amendments,
  });

  // And offers them to the next page the same way (Directo).
  handover.register({
    assemblyId: () => hub.assembly.value?.id,
    document: documentFetch.handoverData,
    amendments: amendments.handoverData,
  });

  /** Base url of the amendment API, by ids once the DTOs are loaded. */
  const amendmentsUrl = computed(() => {
    const assemblyId = hub.assembly.value?.id ?? assemblyParam.value;
    const documentId = document.value?.id ?? documentParam.value;
    return amendmentsApi(assemblyApi(assemblyId), documentId);
  });

  /** Localized path of a page of this document (none = the workspace). */
  function documentPath(page?: "editar" | "revisar" | "consolidado"): string {
    return documentPagePath(
      hub.sectionPath(),
      document.value?.slug ?? documentParam.value,
      page,
    );
  }

  /** Only the first load: a refresh keeps showing the current document. */
  const pending = computed(() => documentPending.value && !document.value);
  const errorStatusCode = computed(() => errorStatus(documentError.value));
  /** The last refresh of the assembly or the document failed. */
  const stale = computed(() => hub.stale.value || documentStale.value);

  async function refreshAll(): Promise<void> {
    await Promise.all([refreshDocument(), amendments.refresh()]);
  }

  return {
    hub,
    assembly: hub.assembly,
    assemblyParam,
    documentParam,
    document,
    base,
    amendments,
    amendmentsUrl,
    documentPath,
    pending,
    error: documentError,
    errorStatusCode,
    stale,
    refreshDocument,
    refreshAll,
  };
}

export type DocumentWorkspace = ReturnType<typeof useDocumentWorkspace>;
