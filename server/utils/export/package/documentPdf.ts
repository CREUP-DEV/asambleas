import type { TDocumentDefinitions } from "pdfmake/interfaces";
import { annexStart } from "../../../../shared/utils/content/writtenClosing";
import type { ExportBrand } from "../brand";
import { loadExportImages, loadVersionBlocks } from "../buildData";
import { loadExportLabels, type ExportLocale } from "../labels";
import { cleanDocumentVersionId, type CleanDocumentSource } from "../pageKeys";
import {
  buildDocumentPdf,
  type ExportAssembly,
  type ExportDocumentMeta,
} from "../pdfBuilder";

/**
 * A text's clean PDF as the documentation package renders it (build.ts),
 * shared with the job that reads its pages when the package has not
 * rendered it (documentPages.ts): both lay out the same definition. The key
 * its pages are stored under is in pageKeys.ts, which readers load.
 */

export function cleanDocumentMeta(
  document: CleanDocumentSource,
  version: "base" | "consolidated",
): ExportDocumentMeta {
  return {
    title: document.title,
    reference: document.reference,
    kind: document.kind,
    format: document.format,
    proponent: document.proponent,
    fileName: null,
    agendaNumbering: null,
    agendaTitle: null,
    finalVote: version === "consolidated" ? document.finalVote : null,
    pendingConciliation:
      version === "consolidated" ? (document.pendingConciliation ?? []) : [],
    // The acta de acuerdos is laid out as its own export lays it out (its
    // closing and the room for the signature), the PDF it signs.
    generated:
      document.generated === "agreements_record" ? document.generated : null,
  };
}

/**
 * The definition of a text's clean PDF, and its blocks' ids in order. With
 * `pageTags`, its blocks carry their ids for the pages the render reads
 * back (the PDF comes out the same). For the text a signed PDF with the
 * closing of its signing stands for (signedVersion), the ids stop before
 * its annexes: the closing goes before them in that PDF and may move them a
 * page on, so their marks are left out rather than shown wrong.
 */
export async function cleanDocumentDefinition(
  assembly: ExportAssembly,
  document: CleanDocumentSource,
  version: "base" | "consolidated",
  locale: ExportLocale,
  brand: ExportBrand,
  options: { pageTags?: boolean; justified?: boolean } = {},
): Promise<{ definition: TDocumentDefinitions; order: string[] }> {
  const versionId = cleanDocumentVersionId(document, version);
  if (!versionId) throw new Error("Package document has no such version");
  const blocks = (await loadVersionBlocks([versionId])).get(versionId) ?? [];
  const images = await loadExportImages([document.id], blocks);
  await loadExportLabels(locale);
  const definition = buildDocumentPdf(
    {
      assembly,
      document: cleanDocumentMeta(document, version),
      body: { variant: "clean", source: version, blocks },
      generatedAt: new Date(),
      images,
    },
    locale,
    brand,
    options,
  );
  const shown =
    document.signedVersion === version
      ? blocks.slice(0, annexStart(blocks))
      : blocks;
  return { definition, order: shown.map((block) => block.id) };
}
