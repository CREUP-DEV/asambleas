import { createHash } from "node:crypto";
import type { AssemblyType } from "../../../../shared/constants/assemblyTypes";
import type {
  AmendmentKind,
  AmendmentStatus,
  ApprovalMethod,
  DocumentFormat,
  DocumentKind,
  MemberKind,
} from "../../../../shared/constants/domain";
import {
  createTranslator,
  exportLabelsFingerprint,
  type ExportLocale,
  type Translate,
} from "../labels";
import type { ExportVote } from "../pdfBuilder";
import {
  CONVOCATION_FOLDER,
  DOCUMENTATION_FOLDER,
  DOCUMENTATION_FOLDER_NAME,
  convocationFolderName,
  layoutDocumentation,
  singleText,
  type DocumentationLayout,
} from "./layout";
import { NameRegistry, safeName } from "./names";
import { PACKAGE_LAYOUT_VERSION } from "./storage";
import { driveAssemblyFolderName } from "../../../../shared/utils/driveFolderName";
import { formatAssemblyOrdinal } from "../../../../shared/utils/assemblyName";

/**
 * What goes into the documentation package of an assembly, and under which
 * path: pure, from what a reader who sees only what is public reads
 * (load.ts). Each file is a piece with a key that changes whenever anything
 * it shows changes; pieces are rendered once and kept (build.ts), so a
 * package rebuilt after one amendment changes renders that amendment alone.
 * The plan's fingerprint changes whenever any path or key does: the ZIP of
 * a fingerprint never needs building twice.
 */

/**
 * Bumped whenever a piece would come out different from the same data (a
 * template or layout change): every piece is rendered again.
 */
// 6: lists stand in from the margin with room between items; a block may
// start a new page. 7: the index of regulations, motions, executive
// reports, accounts, budgets and positionings, the bands of executive
// reports and accounting documents, the approval line's own size
// (2026-11-26). 8: a list item's marker and first line stand in, its next
// lines go back to the margin, as in CREUP's Word documents.
// 9: a positioning's approval line reads as running text, not centred
// (2026-11-28). 10: keys carry the fingerprint of the language's labels,
// an index line reads its heading's plain text, the acta de acuerdos'
// clean PDF is laid out as its own export, a signed text with annexes
// decides its index as the clean one, the Word file of an approved text
// says how it was approved and writes annexes in their own style, the
// final vote's line under a title reads in Spanish in any language
// (2026-12-07). 11: pdfmake 0.3.16 / pdfkit 0.21: line and page breaks
// move (2026-12-07). 12: formulas drawn by the render process, which loads
// MathJax's AMS configuration, which the built app dropped
// (\dfrac, aligned or cases printed as text) (2026-12-08). 13: the
// package labels nothing read (root, convocation, agenda, consolidated)
// left `export.pdf`, whose labels every key fingerprints (2026-12-10).
// 14: the signs Raleway lacks (≥, ≤, ≠, →, ←, ↔, ‰, №...) print in
// Liberation Sans instead of a box (2026-12-11); the agenda prints
// «Retirado» after the item of a document withdrawn after it was published,
// which keeps its number (DOC-6, 2026-12-11). The same release drops the
// presenters, which no PDF prints, from a text's key, and the labels only
// the assembly dossier printed from `export.pdf` (I18N-12, I18N-13,
// 2026-12-12): both move every key once, within this version.
// 15: ⇒ and the other arrows Liberation Sans lacks print in MathJax_Main;
// the annotated PDF dates its legend and marks an annex that names
// executive offices as for internal use (I18N-6, I18N-9, SEG-5,
// 2026-12-12). 16: the annotated PDF leaves unmarked a change of format
// the screen does not show (a blank one) and says what changes of format
// in a note below the block, as the screen; a run with overlapping links
// links to its first safe one in every renderer; the Word file draws a
// formula as the screen does (an unknown command as text, never in red),
// and opens a passage pending conciliation with the PDF's note, small,
// bold and burgundy (ARQ-14, ARQ-33, owner's decisions of 2026-12-16).
export const PACKAGE_RENDERER_VERSION = 16;

// PACKAGE_LAYOUT_VERSION lives with the states that record it (storage.ts).
export { PACKAGE_LAYOUT_VERSION };

/**
 * Longest name of a folder in the ZIP, cut at a word: the copy in Drive
 * keeps an item's whole title, but Windows cannot extract a path past 259
 * characters. With two levels of items the longest path,
 * «20261119 80 AGO ULE/02. Documentación/<32>/<32>/[CONSOLIDADO]
 * 80AGO_RES_12_<80>.docx», is 216 characters (212 for an AGET, whose root
 * has no acronym), and «Extraer todo» puts it in a folder named as the
 * ZIP, «C:\Users\<name>\Downloads\20261119 80 AGO ULE\»: 256 characters
 * and the user's folder name, so a long title two items deep with a long
 * user name can still pass 259 (the user's decision of 2026-12-09 keeps
 * 32).
 */
const ZIP_FOLDER_MAX = 32;
/**
 * Longest name of a file in the ZIP, before its extension: never shorter
 * than a document's name in Drive («[CONSOLIDADO] », the code, the
 * reference and 80 characters of title), so only an uploaded PDF's own
 * name may be cut.
 */
const ZIP_FILE_MAX = 110;

export interface PackageAmendment {
  id: string;
  number: number | null;
  code: string | null;
  kind: AmendmentKind;
  status: AmendmentStatus;
  approvalMethod: ApprovalMethod | null;
  /** Any change to the amendment (text, explanation, outcome) moves it. */
  updatedAt: Date;
  /** Acronyms as the public reads them, the main author first. */
  authors: string[];
  /**
   * The same authors by the id the public reads (every office as the
   * generic "CEA"): what a download filters by. Never part of a piece's
   * key, since the PDF does not show it.
   */
  authorIds: string[];
  sourceCodes: string[];
  transactedInto: string[];
}

export interface PackageDocument {
  id: string;
  agendaItemId: string;
  title: string;
  reference: string | null;
  kind: DocumentKind;
  format: DocumentFormat;
  /**
   * Whether an amendment to it was approved, whoever reads: only then does
   * it go as presented and, once approved, as «[CONSOLIDADO]»; otherwise as
   * its text in force alone (singleText in layout.ts, user's decision of
   * 2026-12-09). Never part of a piece's key, since the PDF does not show
   * it.
   */
  amended: boolean;
  finalVote: ExportVote | null;
  /**
   * Passages its consolidated text leaves pending conciliation (user's
   * decisions of 2026-11-21; ExportDocumentMeta.pendingConciliation), and
   * with `unapplied` the approved amendments the text could not apply
   * (ExportDocumentMeta).
   */
  pendingConciliation?: {
    blockId: string | null;
    codes: string[];
    unapplied?: true;
  }[];
  baseVersionId: string | null;
  consolidatedVersionId: string | null;
  /** The uploaded PDF's URL and its name on disk. */
  fileUrl: string | null;
  storedFile: string | null;
  /**
   * The uploaded PDF's own name, as its presenter uploaded it: what it is
   * called in Drive and in the ZIP (layout.ts). Never part of a key.
   */
  fileName?: string | null;
  /** A document the platform writes itself (`agreements_record`). */
  generated?: string | null;
  /**
   * The acta de acuerdos' signed PDF (URL and name on disk), signing its
   * consolidated text: it stands for that text's rendered PDF.
   */
  signedFileUrl?: string | null;
  signedStoredFile?: string | null;
  /** Published amendments, by number. */
  amendments: PackageAmendment[];
}

export interface PackageItem {
  id: string;
  parentId: string | null;
  numbering: string;
  /** Null when the item carries the title of a document that is not public. */
  title: string | null;
  depth: number;
  /**
   * The document whose automatic sub-item it is: such an item is the
   * document's own place, so a download groups it under its parent.
   */
  automaticFor: string | null;
  /** Public documents under it (published and postponed), for the convocatoria. */
  documents: { title: string; reference: string | null }[];
  /**
   * It carries the title of a document withdrawn after it was published
   * that keeps its number (DOC-6): the agenda prints «Retirado» after it,
   * and its folder stays, empty, so the ones after it keep their names.
   */
  withdrawn?: boolean;
}

export interface PackageAssembly {
  id: string;
  label: string;
  number: number;
  type: AssemblyType;
  startDate: Date;
  endDate: Date;
  location: string;
  /**
   * The host university's acronym («ULE»), as the assembly's folder in
   * Drive is first named (driveHostAcronym): the university of an active
   * council its location names. Null or absent for an AGET and when the
   * location names none. Only the root's name reads it: no piece prints it.
   */
  hostAcronym?: string | null;
  agendaFinal: boolean;
  convocationIntro: string | null;
  /** The signed convocatoria's URL and its name on disk. */
  convocationFileUrl: string | null;
  convocationStoredFile: string | null;
  /**
   * The signed convocatoria's own name, as uploaded: its name in Drive and
   * in the ZIP.
   */
  convocationFileName?: string | null;
  milestones: { key: string; at: Date; note: string | null }[];
}

/** A member who signs some of the package's amendments, as the public reads it. */
export interface PackageAuthor {
  id: string;
  acronym: string;
  name: string;
  kind: MemberKind;
  /** A council's university. */
  university: string | null;
}

export interface PackageSource {
  assembly: PackageAssembly;
  /** The numbered items, depth first. */
  items: PackageItem[];
  /** Published documents, in agenda order. */
  documents: PackageDocument[];
  /** Who signs their amendments (for the download's filters). */
  authors?: PackageAuthor[];
}

export type PieceSpec =
  /** An uploaded PDF, copied as it is. */
  | { kind: "file"; stored: string }
  | { kind: "convocation" }
  | { kind: "agenda" }
  | {
      kind: "document";
      documentId: string;
      version: "base" | "consolidated";
      format: "pdf" | "docx";
    }
  | { kind: "amendment"; documentId: string; amendmentId: string };

export interface PackageEntry {
  /** Path inside the ZIP, with "/" between folders. */
  path: string;
  /**
   * What the file stands for, the same whatever its path or content:
   * `convocation`, `agenda`, `document:<id>:file`,
   * `document:<id>:<base|consolidated>:<pdf|docx>` (a signed PDF takes the
   * slot of the PDF it stands for) and `amendment:<id>`. The copy in Drive
   * keeps one file per slot (server/utils/drive/plan.ts).
   */
  slot: string;
  piece: PieceSpec;
  /** The piece's key: file pieces by their name on disk, the others by a hash. */
  key: string;
  /**
   * What a download filters it by: the document it shows (its text or one
   * of its amendments) and the amendment; neither for the convocatoria and
   * the agenda.
   */
  documentId?: string;
  amendmentId?: string;
}

/**
 * What the ZIP shows, by identity. A ZIP built for an earlier state is only
 * handed out while all of it is still public, as it was (packageStillPublic).
 */
export interface PackageIncludes {
  documents: {
    id: string;
    baseVersionId: string | null;
    consolidatedVersionId: string | null;
    fileUrl: string | null;
  }[];
  amendmentIds: string[];
  convocationFileUrl: string | null;
}

export interface PackagePlan {
  /**
   * The folder everything sits in, which names the ZIP too: «20261119 80
   * AGO ULE», as the assembly's folder in the shared drive is first named
   * (the host's acronym only when it has one: «20261014 33 AGET»).
   */
  root: string;
  entries: PackageEntry[];
  fingerprint: string;
  includes: PackageIncludes;
}

export interface PackageOptions {
  locale: ExportLocale;
  /** Adds the Word version of every text. */
  editable: boolean;
  /** PDFs with justified text (the default) or aligned to the left. */
  justified: boolean;
}

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/**
 * A piece's key. `layout` is its language, and for a PDF aligned to the left
 * also says so (`es:ragged`): a justified PDF keeps the plain language, and
 * a Word file never depends on it. The labels of `locale` (the strings the
 * piece prints, exportLabelsFingerprint) are part of it: a corrected label
 * renders the language's pieces again.
 */
function pieceKey(
  layout: string,
  locale: ExportLocale,
  kind: string,
  inputs: unknown,
): string {
  return hash([
    PACKAGE_RENDERER_VERSION,
    layout,
    exportLabelsFingerprint(locale),
    kind,
    inputs,
  ]).slice(0, 40);
}

/**
 * What a piece shows of the assembly. The label is the one it prints, in the
 * package's language: Spanish keys stay as they were, and a language whose
 * ordinal differs («80th AGO») gets pieces of its own.
 */
function assemblyInputs(assembly: PackageAssembly, locale: ExportLocale) {
  return {
    label: formatAssemblyOrdinal(assembly, locale),
    number: assembly.number,
    type: assembly.type,
    startDate: assembly.startDate.toISOString(),
    endDate: assembly.endDate.toISOString(),
    location: assembly.location,
    agendaFinal: assembly.agendaFinal,
  };
}

function voteInputs(vote: ExportVote | null) {
  return vote ? { ...vote, recordedAt: vote.recordedAt.toISOString() } : null;
}

/** A package entry before the layout gives it its path. */
type PlannedEntry = Omit<PackageEntry, "path">;

/** «Informe.pdf» → «Informe» and «.pdf», by the format the layout says. */
function splitExtension(
  name: string,
  format: "pdf" | "docx",
): { stem: string; extension: string } {
  const extension = `.${format}`;
  return name.toLowerCase().endsWith(extension)
    ? {
        stem: name.slice(0, -extension.length),
        extension: name.slice(-extension.length),
      }
    : { stem: name, extension };
}

/**
 * The ZIP's paths, from the layout the copy in Drive has: under `root`,
 * «01. Convocatoria(s)» and «02. Documentación», each folder and file named
 * as in Drive, then made fit for Windows (names.ts: no character it
 * refuses, no trailing dot, as «3. Título.» ends, no reserved name, folders
 * cut at ZIP_FOLDER_MAX) and told apart again should two come out alike.
 * Only the folders that hold something go in.
 */
function zipEntries(
  root: string,
  type: string,
  layout: DocumentationLayout<PlannedEntry>,
): PackageEntry[] {
  const parents = new Map(
    layout.folders.map((folder) => [folder.slot, folder.parent]),
  );
  const used = new Set<string>();
  for (const file of layout.files) {
    for (
      let slot: string | undefined = file.folder;
      slot !== undefined && !used.has(slot);
      slot = parents.get(slot)
    ) {
      used.add(slot);
    }
  }
  const paths = new Map<string, string>([
    [CONVOCATION_FOLDER, `${root}/${convocationFolderName(type)}`],
    [DOCUMENTATION_FOLDER, `${root}/${DOCUMENTATION_FOLDER_NAME}`],
  ]);
  const registries = new Map<string, NameRegistry>();
  const claim = (folder: string, name: string, extension = ""): string => {
    let names = registries.get(folder);
    if (!names) {
      names = new NameRegistry();
      registries.set(folder, names);
    }
    return names.claim(name, extension);
  };
  for (const folder of layout.folders) {
    const parent = paths.get(folder.parent);
    if (!used.has(folder.slot) || parent === undefined) continue;
    paths.set(
      folder.slot,
      `${parent}/${claim(parent, safeName(folder.name, ZIP_FOLDER_MAX))}`,
    );
  }
  const entries: PackageEntry[] = [];
  for (const file of layout.files) {
    const folder = paths.get(file.folder);
    if (folder === undefined) continue;
    const { stem, extension } = splitExtension(file.name, file.format);
    entries.push({
      ...file.entry,
      path: `${folder}/${claim(folder, safeName(stem, ZIP_FILE_MAX), extension)}`,
    });
  }
  return entries;
}

/** The package of `source`: every path, every piece and the fingerprint. */
export function planPackage(
  source: PackageSource,
  options: PackageOptions,
  t: Translate,
): PackagePlan {
  const { assembly } = source;
  const { locale } = options;
  const pdfLayout = options.justified ? locale : `${locale}:ragged`;
  // Named as the copy in Drive names them, in Spanish whatever the
  // package's language: only what the files say follows it (user's decision
  // of 2026-12-09). The root as the assembly's folder in the shared drive
  // is first named, with the host university's acronym when it has one
  // (hostAcronym, user's decision of 2026-12-09), made fit for Windows as
  // every other name: it also names the download.
  const spanish = locale === "es" ? t : createTranslator("es");
  const root = safeName(
    driveAssemblyFolderName(assembly, assembly.hostAcronym),
  );
  const planned: PlannedEntry[] = [];
  const add = (
    slot: string,
    piece: PieceSpec,
    key: string,
    scope: { documentId?: string; amendmentId?: string } = {},
  ) => planned.push({ slot, piece, key, ...scope });

  const rows = source.items.map((item) => ({
    numbering: item.numbering,
    title: item.title,
    depth: item.depth,
    documents: item.documents,
    ...(item.withdrawn ? { withdrawn: true } : {}),
  }));
  if (assembly.convocationStoredFile) {
    add(
      "convocation",
      { kind: "file", stored: assembly.convocationStoredFile },
      `file:${assembly.convocationStoredFile}`,
    );
  } else {
    add(
      "convocation",
      { kind: "convocation" },
      pieceKey(pdfLayout, locale, "convocation", {
        assembly: assemblyInputs(assembly, locale),
        intro: assembly.convocationIntro,
        milestones: assembly.milestones.map((milestone) => ({
          ...milestone,
          at: milestone.at.toISOString(),
        })),
        rows,
      }),
    );
  }
  add(
    "agenda",
    { kind: "agenda" },
    pieceKey(pdfLayout, locale, "agenda", {
      assembly: assemblyInputs(assembly, locale),
      rows: rows.map(({ documents: _, ...row }) => row),
    }),
  );

  // The documents, in the agenda's order of their items.
  const itemById = new Map(source.items.map((item) => [item.id, item]));
  const documentsByItem = new Map<string, PackageDocument[]>();
  for (const document of source.documents) {
    if (!itemById.has(document.agendaItemId)) continue;
    const list = documentsByItem.get(document.agendaItemId) ?? [];
    list.push(document);
    documentsByItem.set(document.agendaItemId, list);
  }

  const includes: PackageIncludes = {
    documents: [],
    amendmentIds: [],
    convocationFileUrl: assembly.convocationFileUrl,
  };

  for (const item of source.items) {
    for (const document of documentsByItem.get(item.id) ?? []) {
      if (document.format === "file") {
        if (!document.storedFile) continue;
        add(
          `document:${document.id}:file`,
          { kind: "file", stored: document.storedFile },
          `file:${document.storedFile}`,
          { documentId: document.id },
        );
        includes.documents.push({
          id: document.id,
          baseVersionId: null,
          consolidatedVersionId: null,
          fileUrl: document.fileUrl,
        });
        continue;
      }
      if (!document.baseVersionId) continue;
      const meta = {
        title: document.title,
        reference: document.reference,
        kind: document.kind,
        assembly: assemblyInputs(assembly, locale),
      };
      // The text as presented carries no approval: only the consolidated
      // one, once voted, says how it was approved. A text an approved
      // amendment changed keeps both; any other goes only as its text in
      // force (singleText, user's decision of 2026-12-09).
      const versions: {
        version: "base" | "consolidated";
        versionId: string;
        vote: ExportVote | null;
      }[] = [];
      if (!document.consolidatedVersionId || !singleText(document)) {
        versions.push({
          version: "base",
          versionId: document.baseVersionId,
          vote: null,
        });
      }
      if (document.consolidatedVersionId) {
        versions.push({
          version: "consolidated",
          versionId: document.consolidatedVersionId,
          vote: document.finalVote,
        });
      }
      for (const entry of versions) {
        const formats: ("pdf" | "docx")[] = options.editable
          ? ["pdf", "docx"]
          : ["pdf"];
        for (const format of formats) {
          // The signed PDF signs the text in force: the consolidated one,
          // or the base one of a text nothing votes (a report).
          if (
            format === "pdf" &&
            document.signedStoredFile &&
            (entry.version === "consolidated" ||
              !document.consolidatedVersionId)
          ) {
            add(
              `document:${document.id}:${entry.version}:pdf`,
              { kind: "file", stored: document.signedStoredFile },
              `file:${document.signedStoredFile}`,
              { documentId: document.id },
            );
            continue;
          }
          add(
            `document:${document.id}:${entry.version}:${format}`,
            {
              kind: "document",
              documentId: document.id,
              version: entry.version,
              format,
            },
            pieceKey(
              format === "pdf" ? pdfLayout : locale,
              locale,
              `document-${format}`,
              {
                ...meta,
                versionId: entry.versionId,
                vote: voteInputs(entry.vote),
              },
            ),
            { documentId: document.id },
          );
        }
      }
      includes.documents.push({
        id: document.id,
        baseVersionId: document.baseVersionId,
        consolidatedVersionId: document.consolidatedVersionId,
        fileUrl: document.signedFileUrl ?? null,
      });

      for (const { authorIds: _, ...amendment } of document.amendments) {
        add(
          `amendment:${amendment.id}`,
          {
            kind: "amendment",
            documentId: document.id,
            amendmentId: amendment.id,
          },
          pieceKey(pdfLayout, locale, "amendment", {
            ...amendment,
            updatedAt: amendment.updatedAt.toISOString(),
            document: meta,
            baseVersionId: document.baseVersionId,
          }),
          { documentId: document.id, amendmentId: amendment.id },
        );
        includes.amendmentIds.push(amendment.id);
      }
    }
  }

  const entries = zipEntries(
    root,
    assembly.type,
    layoutDocumentation(source, planned, spanish("agendaHiddenTitle")),
  );
  return {
    root,
    entries,
    includes,
    fingerprint: hash([
      PACKAGE_RENDERER_VERSION,
      PACKAGE_LAYOUT_VERSION,
      locale,
      options.editable,
      options.justified,
      entries.map((entry) => [entry.path, entry.key]),
    ]).slice(0, 32),
  };
}

/**
 * Whether everything an older package shows is still public as it was: the
 * same documents with the same texts and PDFs, the same amendments, the
 * same signed convocatoria. A ZIP that fails it is never handed out (a
 * document sent back to its presenters, an amendment unpublished, a PDF
 * replaced, which only managers read once replaced).
 */
export function packageStillPublic(
  shown: PackageIncludes,
  now: PackageIncludes,
): boolean {
  if (shown.convocationFileUrl !== now.convocationFileUrl) return false;
  const documents = new Map(
    now.documents.map((document) => [document.id, document]),
  );
  const sameDocuments = shown.documents.every((document) => {
    const current = documents.get(document.id);
    return (
      current !== undefined &&
      current.baseVersionId === document.baseVersionId &&
      current.fileUrl === document.fileUrl &&
      (document.consolidatedVersionId === null ||
        current.consolidatedVersionId === document.consolidatedVersionId)
    );
  });
  if (!sameDocuments) return false;
  const amendments = new Set(now.amendmentIds);
  return shown.amendmentIds.every((id) => amendments.has(id));
}

/**
 * Whether a ZIP built for an earlier state may be handed out while the
 * current one builds: its paths named as PACKAGE_LAYOUT_VERSION names them
 * (a ZIP of an earlier release's names never is: the build zips the
 * current one again from the pieces it has) and all of it still public as
 * it was (packageStillPublic).
 */
export function olderPackageServable(
  state: { layout?: number; includes: PackageIncludes },
  now: PackageIncludes,
): boolean {
  return (
    state.layout === PACKAGE_LAYOUT_VERSION &&
    packageStillPublic(state.includes, now)
  );
}
