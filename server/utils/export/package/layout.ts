import { ASSEMBLY_TIME_ZONE } from "../../../../shared/utils/calendar";
import type {
  PackageAmendment,
  PackageDocument,
  PackageEntry,
  PackageItem,
  PackageSource,
} from "./plan";
import { AGREEMENTS_RECORD } from "../../../../shared/constants/domain";

/**
 * Where each file of an assembly's documentation goes and what it is
 * called, as the shared drive «Asamblea General» names them
 * (docs/private/plan-drive-2026-12.md): pure, and in Spanish whatever the
 * package's language. The copy in Drive (server/utils/drive/plan.ts) and the
 * ZIP of «Descargar documentación» (planPackage, which then makes each name
 * fit Windows) both read it, so the two hold the same names (user's
 * decision of 2026-12-09):
 *
 *   «01. Convocatoria(s)»   the convocatoria and the agenda
 *   «02. Documentación»     one folder per agenda item («3. Título.»), empty
 *                           ones too, nested as the agenda
 *     <item>/               the item's documents: «80AGO_RES_12_Título»
 *                           (.pdf and .docx), «[CONSOLIDADO] …» once
 *                           approved for a text an approved amendment
 *                           changed
 *                           (any other goes as one file per format, whose
 *                           text in force replaces the one presented:
 *                           singleText), uploaded PDFs under their own name
 *       Enmiendas/          «12. 80AGO_Enmienda_RES_12_UGR_1.pdf»; the
 *         Forma/            formal ones and
 *         Transaccionales/  the transactional ones apart
 *
 * Folders and files are known by their slot (what they stand for), never by
 * name or path, so a renamed document or a renumbered item renames its copy
 * in Drive instead of making another.
 */

/** The two folders at an assembly folder's top (drive_assemblies). */
export const CONVOCATION_FOLDER = "convocation";
export const DOCUMENTATION_FOLDER = "documentation";

export interface LayoutFolder {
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

/** What the layout reads of a package entry: never its path. */
export type LayoutEntry = Pick<PackageEntry, "slot" | "piece" | "documentId">;

export interface LayoutFile<E extends LayoutEntry = LayoutEntry> {
  /**
   * What the file stands for in the copy: the entry's slot, except that the
   * text in force of a text that goes as one file (singleText) keeps its
   * base text's slot, so its approval and its signed PDF are new revisions
   * of one file in Drive.
   */
  slot: string;
  /** The slot of its folder. */
  folder: string;
  name: string;
  format: "pdf" | "docx";
  entry: E;
}

export interface DocumentationLayout<E extends LayoutEntry = LayoutEntry> {
  /** Parents before children, every agenda item's folder among them. */
  folders: LayoutFolder[];
  /** In the entries' order; an entry the layout has no place for is left out. */
  files: LayoutFile<E>[];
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
export function uploadedName(
  fileName: string | null | undefined,
): string | null {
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
  if (document.generated === AGREEMENTS_RECORD) {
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

/** «01. Convocatorias» (AGO) or «01. Convocatoria» (AGE, AGET). */
export function convocationFolderName(type: string): string {
  return type === "AGO" ? "01. Convocatorias" : "01. Convocatoria";
}

export const DOCUMENTATION_FOLDER_NAME = "02. Documentación";

/**
 * Whether a text goes as one file per format holding its text in force
 * (as presented, then as approved, then the signed PDF once signed; in
 * Drive, new revisions of the same file), never as presented plus a
 * «[CONSOLIDADO]» once approved: every text no approved amendment changed,
 * whether it admits amendments or not, and the acta de acuerdos (user's
 * decisions of 2026-12-09). Corrections of form do not count: they are not
 * amendments, and come as new revisions of the file in force. A text with
 * an approved amendment keeps the pair, so what was presented stays beside
 * what the assembly approved.
 */
export function singleText(
  document: Pick<PackageDocument, "amended" | "generated">,
): boolean {
  return document.generated === AGREEMENTS_RECORD || !document.amended;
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

/**
 * The folders and files of `entries` (a package plan's, or its entries
 * before they have paths): every agenda item's folder, empty ones too, and
 * each entry's folder and name. `hiddenTitle` names an item whose title is
 * not public, in Spanish.
 */
export function layoutDocumentation<E extends LayoutEntry>(
  source: PackageSource,
  entries: readonly E[],
  hiddenTitle: string,
): DocumentationLayout<E> {
  const { assembly } = source;
  const code = assemblyCode(assembly);
  const month = assemblyMonth(assembly.startDate);
  const names = new FolderNames();
  const folders: LayoutFolder[] = [];
  const files: LayoutFile<E>[] = [];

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

  const plannedSlots = new Set(entries.map((entry) => entry.slot));
  for (const entry of entries) {
    const piece = entry.piece;
    const add = (
      folder: string,
      name: string,
      format: "pdf" | "docx" = "pdf",
      slot = entry.slot,
    ) =>
      files.push({
        slot,
        folder,
        name: names.claim(folder, name),
        format,
        entry,
      });

    if (entry.slot === "convocation") {
      add(
        CONVOCATION_FOLDER,
        (piece.kind === "file" && uploadedName(assembly.convocationFileName)) ||
          `${code}_Convocatoria_${month}.pdf`,
      );
      continue;
    }
    if (entry.slot === "agenda") {
      add(CONVOCATION_FOLDER, `${code}_ODD_${month}.pdf`);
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
      );
      continue;
    }
    if (entry.slot === `document:${document.id}:file`) {
      add(
        itemFolder,
        uploadedName(document.fileName) ?? `${stems.get(document.id)}.pdf`,
      );
      continue;
    }
    const match = entry.slot.match(/:(base|consolidated):(pdf|docx)$/);
    if (!match) continue;
    const version = match[1]!;
    const format = match[2] as "pdf" | "docx";
    const stem = stems.get(document.id)!;
    // One file per format holding the text in force, under the base text's
    // slot, never a «[CONSOLIDADO]» beside it (singleText). The package
    // plans only the text in force of such a text; the base one is passed
    // over here as well should both come.
    if (singleText(document)) {
      if (
        version === "base" &&
        plannedSlots.has(`document:${document.id}:consolidated:${format}`)
      ) {
        continue;
      }
      add(
        itemFolder,
        `${stem}.${format}`,
        format,
        `document:${document.id}:base:${format}`,
      );
      continue;
    }
    add(
      itemFolder,
      `${version === "consolidated" ? "[CONSOLIDADO] " : ""}${stem}.${format}`,
      format,
    );
  }

  return { folders, files };
}
