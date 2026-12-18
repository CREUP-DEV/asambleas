import type { Ref } from "vue";
import type { PackagePreset } from "~/components/export/-packageFilters";
import type { AmendmentSheetRow, GeneralSheetRow } from "./-model";

/**
 * «Descargar» beside each list's filters (user's decision of 2026-11-20):
 * the documentation package of what the list shows as it stands, filters,
 * search and kept rows included. «General» gives the published documents
 * of its rows, with their texts and amendments; «Enmiendas» the amendments
 * it shows, without the text (ExportPackageDialog says how many of them are
 * not published, which never go). The dialog's own filters are at hand.
 */
export function useControlSheetPackage(options: {
  selectedDocument: Readonly<Ref<{ id: string } | null>>;
  shownGeneral: Readonly<Ref<GeneralSheetRow[]>>;
  shownAmendments: Readonly<Ref<AmendmentSheetRow[]>>;
}) {
  const packageOpen = ref(false);
  const packagePreset = ref<PackagePreset | null>(null);
  const generalPackageDocuments = computed(() =>
    options.shownGeneral.value.flatMap((row) =>
      row.kind === "item"
        ? row.documents
            .filter((document) => document.status === "published")
            .map((document) => document.id)
        : [],
    ),
  );
  function openGeneralPackage(): void {
    packagePreset.value = { documentIds: generalPackageDocuments.value };
    packageOpen.value = true;
  }
  function openAmendmentsPackage(): void {
    const document = options.selectedDocument.value;
    if (!document) return;
    packagePreset.value = {
      documentIds: [document.id],
      texts: false,
      amendmentIds: options.shownAmendments.value.map(
        (row) => row.amendment.id,
      ),
    };
    packageOpen.value = true;
  }

  return {
    packageOpen,
    packagePreset,
    generalPackageDocuments,
    openGeneralPackage,
    openAmendmentsPackage,
  };
}
