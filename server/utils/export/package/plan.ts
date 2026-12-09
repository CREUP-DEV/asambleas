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
  exportLabelsFingerprint,
  type ExportLocale,
  type Translate,
} from "../labels";
import type { ExportVote } from "../pdfBuilder";
import { NameRegistry, safeName, sortableNumbering } from "./names";
import { formatAssemblyOrdinal } from "../../../../shared/utils/slug";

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
// (\dfrac, aligned or cases printed as text) (2026-12-08).
export const PACKAGE_RENDERER_VERSION = 12;

/** Longest folder name taken from an agenda item's title. */
const FOLDER_TITLE_MAX = 50;
/** Longest file name taken from a document's reference and title. */
const FILE_TITLE_MAX = 60;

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
  /** Who presents it, as the public reads it. */
  proponent: string | null;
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
   * The uploaded PDF's own name, as its presenter uploaded it: what its copy
   * in Drive is called (server/utils/drive/plan.ts). Never part of a key.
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
}

export interface PackageAssembly {
  id: string;
  label: string;
  number: number;
  type: AssemblyType;
  startDate: Date;
  endDate: Date;
  location: string;
  agendaFinal: boolean;
  convocationIntro: string | null;
  /** The signed convocatoria's URL and its name on disk. */
  convocationFileUrl: string | null;
  convocationStoredFile: string | null;
  /** The signed convocatoria's own name, as uploaded (for its copy in Drive). */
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
  /** The folder everything sits in, which names the ZIP too. */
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

function documentName(document: PackageDocument): string {
  return safeName(
    document.reference
      ? `${document.reference} ${document.title}`
      : document.title,
    FILE_TITLE_MAX,
  );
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
  const root = safeName(
    t("package.root", { assembly: formatAssemblyOrdinal(assembly, locale) }),
    80,
  );
  const entries: PackageEntry[] = [];
  const add = (
    path: string,
    slot: string,
    piece: PieceSpec,
    key: string,
    scope: { documentId?: string; amendmentId?: string } = {},
  ) => entries.push({ path, slot, piece, key, ...scope });

  const rootNames = new NameRegistry();
  const rows = source.items.map((item) => ({
    numbering: item.numbering,
    title: item.title,
    depth: item.depth,
    documents: item.documents,
  }));
  if (assembly.convocationStoredFile) {
    add(
      `${root}/${rootNames.claim(`00 ${t("package.convocation")}`, ".pdf")}`,
      "convocation",
      { kind: "file", stored: assembly.convocationStoredFile },
      `file:${assembly.convocationStoredFile}`,
    );
  } else {
    add(
      `${root}/${rootNames.claim(`00 ${t("package.convocation")}`, ".pdf")}`,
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
    `${root}/${rootNames.claim(`00 ${t("package.agenda")}`, ".pdf")}`,
    "agenda",
    { kind: "agenda" },
    pieceKey(pdfLayout, locale, "agenda", {
      assembly: assemblyInputs(assembly, locale),
      rows: rows.map(({ documents: _, ...row }) => row),
    }),
  );

  // Folders: an item gets one only when something under it is in the
  // package; its path follows the agenda's numbers.
  const itemById = new Map(source.items.map((item) => [item.id, item]));
  const documentsByItem = new Map<string, PackageDocument[]>();
  for (const document of source.documents) {
    if (!itemById.has(document.agendaItemId)) continue;
    const list = documentsByItem.get(document.agendaItemId) ?? [];
    list.push(document);
    documentsByItem.set(document.agendaItemId, list);
  }
  const folders = new Map<string, string>();
  const folderNames = new Map<string, NameRegistry>([[root, rootNames]]);
  const registry = (folder: string) => {
    let names = folderNames.get(folder);
    if (!names) {
      names = new NameRegistry();
      folderNames.set(folder, names);
    }
    return names;
  };
  const folderOf = (item: PackageItem): string => {
    const known = folders.get(item.id);
    if (known) return known;
    const parent = item.parentId ? itemById.get(item.parentId) : undefined;
    const parentFolder = parent ? folderOf(parent) : root;
    const title = item.title ?? t("agendaHiddenTitle");
    const name = registry(parentFolder).claim(
      safeName(
        `${sortableNumbering(item.numbering)} ${safeName(title, FOLDER_TITLE_MAX)}`,
        FOLDER_TITLE_MAX + 12,
      ),
    );
    const folder = `${parentFolder}/${name}`;
    folders.set(item.id, folder);
    return folder;
  };

  const includes: PackageIncludes = {
    documents: [],
    amendmentIds: [],
    convocationFileUrl: assembly.convocationFileUrl,
  };

  for (const item of source.items) {
    const documents = documentsByItem.get(item.id) ?? [];
    if (documents.length === 0) continue;
    const folder = folderOf(item);
    const names = registry(folder);
    const withAmendments = documents.filter(
      (document) =>
        document.format === "structured" && document.amendments.length > 0,
    );
    for (const document of documents) {
      const name = documentName(document);
      if (document.format === "file") {
        if (!document.storedFile) continue;
        add(
          `${folder}/${names.claim(name, ".pdf")}`,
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
        proponent: document.proponent,
        assembly: assemblyInputs(assembly, locale),
      };
      const versions: {
        version: "base" | "consolidated";
        versionId: string;
        name: string;
        vote: ExportVote | null;
      }[] = [
        // The text as presented carries no approval: only the consolidated
        // one, once voted, says how it was approved.
        {
          version: "base",
          versionId: document.baseVersionId,
          name,
          vote: null,
        },
      ];
      if (document.consolidatedVersionId) {
        versions.push({
          version: "consolidated",
          versionId: document.consolidatedVersionId,
          name: `${name} (${t("package.consolidated")})`,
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
              `${folder}/${names.claim(entry.name, ".pdf")}`,
              `document:${document.id}:${entry.version}:pdf`,
              { kind: "file", stored: document.signedStoredFile },
              `file:${document.signedStoredFile}`,
              { documentId: document.id },
            );
            continue;
          }
          add(
            `${folder}/${names.claim(entry.name, `.${format}`)}`,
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

      if (document.amendments.length === 0) continue;
      const amendmentsFolder = `${folder}/${names.claim(
        withAmendments.length > 1
          ? safeName(`${t("package.amendments")} ${name}`, FILE_TITLE_MAX + 12)
          : t("package.amendments"),
      )}`;
      const amendmentNames = registry(amendmentsFolder);
      for (const { authorIds: _, ...amendment } of document.amendments) {
        const label =
          amendment.code ??
          (amendment.number !== null ? String(amendment.number) : amendment.id);
        add(
          `${amendmentsFolder}/${amendmentNames.claim(safeName(label), ".pdf")}`,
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

  return {
    root,
    entries,
    includes,
    fingerprint: hash([
      PACKAGE_RENDERER_VERSION,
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
