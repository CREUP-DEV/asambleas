import { ASSEMBLY_TIME_ZONE } from "../../../shared/utils/calendar";
import type { Translate } from "../export/labels";
import type {
  PackageAmendment,
  PackageDocument,
  PackageEntry,
  PackageItem,
  PackagePlan,
  PackageSource,
} from "../export/package/plan";

/**
 * What the copy in Drive should hold, from the documentation package's
 * plan (Spanish, with the Word versions, justified): pure. The package
 * decides what is public and renders it; this only says where each file
 * goes and what it is called, following the shared drive's own layout
 * (docs/private/plan-drive-2026-12.md):
 *
 *   «01. Convocatoria(s)»   the convocatoria and the agenda
 *   «02. Documentación»     one folder per agenda item («3. Título.»), empty
 *                           ones too, nested as the agenda
 *     <item>/               the item's documents: «80AGO_RES_12_Título»
 *                           (.pdf and .docx), «[CONSOLIDADO] …» once
 *                           approved (never for the acta de acuerdos: one
 *                           file per format, whose text in force replaces
 *                           the base one as a new revision), uploaded PDFs
 *                           under their own name
 *       Enmiendas/          «12. 80AGO_Enmienda_RES_12_UGR_1.pdf»; the
 *         Forma/            formal ones and
 *         Transaccionales/  the transactional ones apart
 *
 * Folders and files are known by their slot (what they stand for), never
 * by name or path, so a renamed document or a renumbered item renames its
 * copy instead of making another.
 */

/** The folders an assembly is bound to (drive_assemblies). */
export const CONVOCATION_FOLDER = "convocation";
export const DOCUMENTATION_FOLDER = "documentation";

export const PDF_MIME = "application/pdf";
export const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export interface DriveFolderSpec {
  /** `item:<id>`, `amendments:<documentId>[:formal|:transactional]`. */
  slot: string;
  /** The slot of the folder it sits in. */
  parent: string;
  name: string;
  /**
   * The agenda's number of an item (its last part), to find a folder a
   * person made for it whose title reads differently.
   */
  number?: string;
}

export interface DriveFileSpec {
  /**
   * The package entry's slot (PackageEntry.slot); the acta de acuerdos' text
   * in force keeps its base text's slot (planDrive), so its approval and its
   * signed PDF are new revisions of one file.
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

/** «80AGO»: number and type, as the drive's files start. */
export function assemblyCode(assembly: { number: number; type: string }) {
  return `${assembly.number}${assembly.type}`;
}

/** «202611»: the year and month the session opens, in Madrid. */
export function assemblyMonth(startDate: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ASSEMBLY_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(startDate);
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  return `${year}${month}`;
}

/** Spaces collapsed, control characters out, at most `max` characters. */
export function cleanName(value: string, max = 200): string {
  const clean = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > max ? clean.slice(0, max).trimEnd() : clean;
}

/**
 * A title as the drive's file names write it: words joined by «_», without
 * the characters a downloaded copy could not keep on Windows, cut at a
 * word within `max` characters.
 */
export function fileWords(value: string, max = 80): string {
  const words = cleanName(value)
    .replace(/[\\/:*?"<>|]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  let out = "";
  for (const word of words) {
    const next = out ? `${out}_${word}` : word;
    if (next.length > max) break;
    out = next;
  }
  return out || words.join("_").slice(0, max);
}

/**
 * «RES 012/2026» → «RES_12»: the reference without its year and without the
 * zeros in front of its number (only the file name: the reference the app
 * and the official texts show keeps them).
 */
export function referenceCode(reference: string | null): string | null {
  if (!reference) return null;
  const match = reference.trim().match(/^([A-Za-zÀ-ÿ]+)\s*(\d+)/);
  return match
    ? `${match[1]}_${match[2]!.replace(/^0+(?=\d)/, "")}`
    : fileWords(reference, 20) || null;
}

/** «UGR1» → «UGR_1», «T3» → «T_3»; joint codes keep their parts. */
export function amendmentCodeWords(code: string): string {
  const clean = fileWords(code, 40);
  const match = clean.match(/^(.*?[^\d_])_?(\d+)$/);
  return match ? `${match[1]}_${match[2]}` : clean;
}

function withExtension(name: string, extension: string): string {
  return name.toLowerCase().endsWith(`.${extension}`)
    ? name
    : `${name}.${extension}`;
}

/** An uploaded file's own name, cleaned, or null when it says nothing. */
function uploadedName(fileName: string | null | undefined): string | null {
  if (!fileName) return null;
  const clean = cleanName(fileName.replace(/[\\/]/g, " "), 180);
  const stem = clean.replace(/\.pdf$/i, "").trim();
  return stem ? withExtension(clean, "pdf") : null;
}

/** «3. Título.»: the item's own number (its last part) and its title. */
export function itemFolderName(
  item: Pick<PackageItem, "numbering" | "title">,
  hiddenTitle: string,
): string {
  const number = item.numbering.split(".").filter(Boolean).at(-1) ?? "";
  const title = cleanName(item.title || hiddenTitle, 180);
  const closed = /[.?!…)»"]$/.test(title) ? title : `${title}.`;
  return number ? `${number}. ${closed}` : closed;
}

/** A document's name without extension: «80AGO_RES_12_Título». */
export function documentStem(
  code: string,
  document: Pick<PackageDocument, "title" | "reference" | "generated">,
): string {
  if (document.generated === "agreements_record") {
    return `${code}_Acta_Acuerdos`;
  }
  const reference = referenceCode(document.reference);
  const title = fileWords(document.title || "Documento");
  return [code, reference, title].filter(Boolean).join("_");
}

/** The short name of a document inside its amendments' names. */
function documentCodeForAmendments(
  document: Pick<PackageDocument, "title" | "reference">,
): string {
  return referenceCode(document.reference) ?? fileWords(document.title, 30);
}

export function amendmentFileName(
  code: string,
  document: Pick<PackageDocument, "title" | "reference">,
  amendment: Pick<PackageAmendment, "number" | "code" | "id">,
): string {
  const label = amendment.code
    ? amendmentCodeWords(amendment.code)
    : amendment.number !== null
      ? String(amendment.number)
      : amendment.id;
  const name = `${code}_Enmienda_${documentCodeForAmendments(document)}_${label}.pdf`;
  return amendment.number !== null ? `${amendment.number}. ${name}` : name;
}

/** Names already given in a folder: a second one gets « (2)». */
class FolderNames {
  private readonly taken = new Map<string, Set<string>>();

  claim(folder: string, name: string): string {
    let names = this.taken.get(folder);
    if (!names) {
      names = new Set();
      this.taken.set(folder, names);
    }
    const dot = name.lastIndexOf(".");
    const hasExtension = dot > 0 && name.length - dot <= 5;
    const stem = hasExtension ? name.slice(0, dot) : name;
    const extension = hasExtension ? name.slice(dot) : "";
    let candidate = name;
    for (let n = 2; names.has(candidate.toLowerCase()); n += 1) {
      candidate = `${stem} (${n})${extension}`;
    }
    names.add(candidate.toLowerCase());
    return candidate;
  }
}

export function planDrive(
  source: PackageSource,
  plan: PackagePlan,
  t: Translate,
): DrivePlan {
  const { assembly } = source;
  const code = assemblyCode(assembly);
  const month = assemblyMonth(assembly.startDate);
  const hiddenTitle = t("agendaHiddenTitle");
  const names = new FolderNames();
  const folders: DriveFolderSpec[] = [];
  const files: DriveFileSpec[] = [];

  // One folder per numbered item, empty ones too, as the drive has them.
  const itemById = new Map(source.items.map((item) => [item.id, item]));
  for (const item of source.items) {
    const parent =
      item.parentId && itemById.has(item.parentId)
        ? `item:${item.parentId}`
        : DOCUMENTATION_FOLDER;
    folders.push({
      slot: `item:${item.id}`,
      parent,
      name: names.claim(parent, itemFolderName(item, hiddenTitle)),
      number: item.numbering.split(".").filter(Boolean).at(-1),
    });
  }

  const documents = new Map(source.documents.map((d) => [d.id, d]));
  const stems = new Map(
    source.documents.map((d) => [d.id, documentStem(code, d)]),
  );
  // An item's documents with amendments: more than one, and each gets an
  // «Enmiendas <documento>» of its own.
  const withAmendments = new Map<string, number>();
  for (const document of source.documents) {
    if (document.format !== "structured" || document.amendments.length === 0) {
      continue;
    }
    withAmendments.set(
      document.agendaItemId,
      (withAmendments.get(document.agendaItemId) ?? 0) + 1,
    );
  }
  const amendmentFolders = new Set<string>();
  const amendmentFolder = (
    document: PackageDocument,
    kind: PackageAmendment["kind"],
  ): string => {
    const itemFolder = `item:${document.agendaItemId}`;
    const main = `amendments:${document.id}`;
    if (!amendmentFolders.has(main)) {
      amendmentFolders.add(main);
      folders.push({
        slot: main,
        parent: itemFolder,
        name: names.claim(
          itemFolder,
          (withAmendments.get(document.agendaItemId) ?? 0) > 1
            ? `Enmiendas ${stems.get(document.id)}`
            : "Enmiendas",
        ),
      });
    }
    if (kind === "partial") return main;
    const sub = `${main}:${kind}`;
    if (!amendmentFolders.has(sub)) {
      amendmentFolders.add(sub);
      folders.push({
        slot: sub,
        parent: main,
        name: names.claim(
          main,
          kind === "formal" ? "Forma" : "Transaccionales",
        ),
      });
    }
    return sub;
  };

  const plannedSlots = new Set(plan.entries.map((entry) => entry.slot));
  for (const entry of plan.entries) {
    const piece = entry.piece;
    const add = (
      folder: string,
      name: string,
      mimeType: string,
      slot = entry.slot,
    ) =>
      files.push({
        slot,
        folder,
        name: names.claim(folder, name),
        key: entry.key,
        mimeType,
        entry,
      });

    if (entry.slot === "convocation") {
      add(
        CONVOCATION_FOLDER,
        (piece.kind === "file" && uploadedName(assembly.convocationFileName)) ||
          `${code}_Convocatoria_${month}.pdf`,
        PDF_MIME,
      );
      continue;
    }
    if (entry.slot === "agenda") {
      add(CONVOCATION_FOLDER, `${code}_ODD_${month}.pdf`, PDF_MIME);
      continue;
    }
    const document = entry.documentId
      ? documents.get(entry.documentId)
      : undefined;
    if (!document || !itemById.has(document.agendaItemId)) continue;
    const itemFolder = `item:${document.agendaItemId}`;

    if (piece.kind === "amendment") {
      const amendment = document.amendments.find(
        (a) => a.id === piece.amendmentId,
      );
      if (!amendment) continue;
      add(
        amendmentFolder(document, amendment.kind),
        amendmentFileName(code, document, amendment),
        PDF_MIME,
      );
      continue;
    }
    if (entry.slot === `document:${document.id}:file`) {
      add(
        itemFolder,
        uploadedName(document.fileName) ?? `${stems.get(document.id)}.pdf`,
        PDF_MIME,
      );
      continue;
    }
    const match = entry.slot.match(/:(base|consolidated):(pdf|docx)$/);
    if (!match) continue;
    const [, version, format] = match;
    const stem = stems.get(document.id)!;
    const mimeType = format === "docx" ? DOCX_MIME : PDF_MIME;
    // The acta de acuerdos is never amended: one file per format holding its
    // text in force (the base text, then the version its approval writes,
    // then the signed PDF), each a new revision of the same file under the
    // base text's slot, never a «[CONSOLIDADO]» beside it (user's decision
    // of 2026-12-09).
    if (document.generated === "agreements_record") {
      if (
        version === "base" &&
        plannedSlots.has(`document:${document.id}:consolidated:${format}`)
      ) {
        continue;
      }
      add(
        itemFolder,
        `${stem}.${format}`,
        mimeType,
        `document:${document.id}:base:${format}`,
      );
      continue;
    }
    add(
      itemFolder,
      `${version === "consolidated" ? "[CONSOLIDADO] " : ""}${stem}.${format}`,
      mimeType,
    );
  }

  return { folders, files };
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

/** «01. Convocatorias» (AGO) or «01. Convocatoria» (AGE, AGET). */
export function convocationFolderName(type: string): string {
  return type === "AGO" ? "01. Convocatorias" : "01. Convocatoria";
}

export const DOCUMENTATION_FOLDER_NAME = "02. Documentación";

export function isConvocationFolderName(name: string): boolean {
  return /^0?1\s*[.)-]?\s*convocatorias?\s*$/i.test(cleanName(name));
}

export function isDocumentationFolderName(name: string): boolean {
  return /^0?2\s*[.)-]?\s*documentaci[oó]n\s*$/i.test(cleanName(name));
}
