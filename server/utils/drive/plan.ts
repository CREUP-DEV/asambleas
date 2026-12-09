import type { Translate } from "../export/labels";
import type {
  PackageEntry,
  PackagePlan,
  PackageSource,
} from "../export/package/plan";
import {
  cleanName,
  layoutDocumentation,
  type LayoutFolder,
} from "../export/package/layout";

/**
 * What the copy in Drive should hold, from the documentation package's
 * plan (Spanish, with the Word versions, justified): pure. The package
 * decides what is public and renders it; where each file goes and what it
 * is called is the shared drive's own layout (layoutDocumentation in
 * server/utils/export/package/layout.ts, which the ZIP of «Descargar
 * documentación» follows too, user's decision of 2026-12-09):
 *
 *   «01. Convocatoria(s)»   the convocatoria and the agenda
 *   «02. Documentación»     one folder per agenda item («3. Título.»)
 *     <item>/               «80AGO_RES_12_Título», «[CONSOLIDADO] …»
 *       Enmiendas/          «12. 80AGO_Enmienda_RES_12_UGR_1.pdf»
 *
 * Folders and files are known by their slot (what they stand for), never
 * by name or path, so a renamed document or a renumbered item renames its
 * copy instead of making another.
 */

export {
  CONVOCATION_FOLDER,
  DOCUMENTATION_FOLDER,
  DOCUMENTATION_FOLDER_NAME,
  amendmentCodeWords,
  amendmentFileName,
  assemblyCode,
  assemblyMonth,
  cleanName,
  convocationFolderName,
  documentStem,
  fileWords,
  itemFolderName,
  referenceCode,
  singleText,
} from "../export/package/layout";

export const PDF_MIME = "application/pdf";
export const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export type DriveFolderSpec = LayoutFolder;

export interface DriveFileSpec {
  /**
   * The package entry's slot (PackageEntry.slot); the text in force of a
   * text that goes as one file (singleText: the acta de acuerdos and every
   * text that does not admit amendments) keeps its base text's slot, so its
   * approval and its signed PDF are new revisions of one file.
   */
  slot: string;
  folder: string;
  name: string;
  /** Changes whenever its content does (the package piece's key). */
  key: string;
  mimeType: string;
  entry: PackageEntry;
}

export interface DrivePlan {
  /** Parents before children. */
  folders: DriveFolderSpec[];
  files: DriveFileSpec[];
}

export function planDrive(
  source: PackageSource,
  plan: PackagePlan,
  t: Translate,
): DrivePlan {
  const layout = layoutDocumentation(
    source,
    plan.entries,
    t("agendaHiddenTitle"),
  );
  return {
    folders: layout.folders,
    files: layout.files.map((file) => ({
      slot: file.slot,
      folder: file.folder,
      name: file.name,
      key: file.entry.key,
      mimeType: file.format === "docx" ? DOCX_MIME : PDF_MIME,
      entry: file.entry,
    })),
  };
}

/**
 * A folder name reduced to what a person would type the same: no number in
 * front, no accents, no punctuation, lower case.
 */
export function folderTitleKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/^\s*\d+(\s*\.\s*\d+)*\s*[.)-]?\s*/, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The number a folder's name starts with («17. …» → «17»), if any. */
export function folderNumber(name: string): string | null {
  return name.match(/^\s*(\d+)\s*[.)-]/)?.[1] ?? null;
}

/**
 * The folders a person already made for the items of one parent, among the
 * parent's folders not bound to anything else, all siblings at once so the
 * answer does not depend on their order:
 *
 * 1. the same title and the same number;
 * 2. the same title (punctuation, case and accents aside), whatever its
 *    number: an item renumbered keeps its folder;
 * 3. the only folder with the item's number, among those whose title is
 *    no sibling's: a retitled item keeps its folder, and a new item never
 *    takes the folder of the one whose number it took.
 */
export function matchFolders<T extends { id: string; name: string }>(
  specs: readonly Pick<DriveFolderSpec, "slot" | "name" | "number">[],
  candidates: readonly T[],
): Map<string, T> {
  const matched = new Map<string, T>();
  const claimed = new Set<string>();
  const titles = new Map(candidates.map((c) => [c.id, folderTitleKey(c.name)]));
  const take = (
    spec: Pick<DriveFolderSpec, "slot">,
    accept: (candidate: T) => boolean,
  ) => {
    if (matched.has(spec.slot)) return;
    const found = candidates.find((c) => !claimed.has(c.id) && accept(c));
    if (!found) return;
    claimed.add(found.id);
    matched.set(spec.slot, found);
  };
  for (const spec of specs) {
    if (!spec.number) continue;
    const key = folderTitleKey(spec.name);
    take(
      spec,
      (c) => titles.get(c.id) === key && folderNumber(c.name) === spec.number,
    );
  }
  for (const spec of specs) {
    const key = folderTitleKey(spec.name);
    take(spec, (c) => titles.get(c.id) === key);
  }
  const siblingTitles = new Set(specs.map((spec) => folderTitleKey(spec.name)));
  for (const spec of specs) {
    if (!spec.number || matched.has(spec.slot)) continue;
    const byNumber = candidates.filter(
      (c) =>
        !claimed.has(c.id) &&
        !siblingTitles.has(titles.get(c.id)!) &&
        folderNumber(c.name) === spec.number,
    );
    if (byNumber.length === 1) take(spec, (c) => c.id === byNumber[0]!.id);
  }
  return matched;
}

export function isConvocationFolderName(name: string): boolean {
  return /^0?1\s*[.)-]?\s*convocatorias?\s*$/i.test(cleanName(name));
}

export function isDocumentationFolderName(name: string): boolean {
  return /^0?2\s*[.)-]?\s*documentaci[oó]n\s*$/i.test(cleanName(name));
}
