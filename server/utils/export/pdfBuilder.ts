import type {
  Content,
  ContentText,
  DynamicBackground,
  DynamicContent,
  Style,
  TDocumentDefinitions,
  TableCell,
} from "pdfmake/interfaces";
import type { AssemblyType } from "../../../shared/constants/assemblyTypes";
import type {
  AdmissionStatus,
  AmendmentKind,
  AmendmentStatus,
  ApprovalMethod,
  DocumentFormat,
  DocumentKind,
  Majority,
  VoteMethod,
  VoteResult,
} from "../../../shared/constants/domain";
import type { Block, ConsolidatedBlock } from "../../../shared/types/content";
import {
  fillApprovalLines,
  isApprovalLine,
} from "../../../shared/utils/content/approvalLine";
import {
  CREUP_LEGAL,
  RECORD_CLOSING_BLOCK_IDS,
  signatureClosingBlocks,
  RECORD_SIGNATURE_ROOM_IDS,
  RECORD_SIGNATURE_SPACER,
} from "../../../shared/utils/agreementsRecord";
import { annexStart } from "../../../shared/utils/content/writtenClosing";
import { formatAssemblyOrdinal } from "../../../shared/utils/slug";
import {
  thirdCount,
  voteTextKey,
  type RejectionBase,
} from "../../../shared/utils/votes";
import {
  BRAND_RED,
  CONTACT,
  COVER,
  LOGOS,
  PAGE_WIDTH,
  TEMPLATE_MARGINS,
  bandLabelKey,
  bandNamesAssociation,
  hasIndex,
  BRAND_OUTLINE_GEOMETRY,
  hasCover,
  type ExportBrand,
} from "./brand";
import {
  PDF_OUTLINE_KEY,
  brandOutlineNode,
  brandTextOutline,
  type BrandOutlineNode,
  type BrandOutlineSpec,
} from "./brandOutline";
import {
  CONTENT_STYLES,
  CREUP_RED,
  LinkRegistry,
  MUTED_GREY,
  TEMPLATE_TABLE_LAYOUT,
  annotatedToPdf,
  blocksToPdf,
  linksToPdf,
  pdfImages,
  type ExportImage,
  type PdfContentContext,
} from "./content";
import {
  EXPORT_INTL_LOCALES,
  createFormatLabeller,
  createTranslator,
  formatExportDate,
  formatExportDateRange,
  formatExportDateTime,
  type ExportLocale,
  type Translate,
} from "./labels";
import { PAGE_NUMBER_MARK, PAGE_TOTAL_MARK, pdfFunction } from "./pdfSerial";

export type { ExportLocale } from "./labels";
export type { ExportBrand } from "./brand";

/**
 * pdfmake document definitions for exports. Pure: buildData.ts loads and
 * filters everything, and the export worker reads the letterhead files
 * (`ExportBrand`), so these functions only lay the data out. The layout
 * follows CREUP's document template (brand.ts and CONTENT_STYLES).
 */

// Data ------------------------------------------------------------------

export interface ExportAssembly {
  /**
   * formatAssemblyLabel, the Spanish «80.ª AGO». What the export prints is
   * formatAssemblyOrdinal in the export's language («80th AGO»).
   */
  label: string;
  number: number;
  type: AssemblyType;
  startDate: Date;
  endDate: Date;
  location: string;
}

export interface ExportVote {
  inFavor: number;
  against: number;
  /** Show of hands, roll call and the portal. */
  abstentions: number;
  /** A secret vote's blank ballots, which stand where abstentions would. */
  blank: number;
  /** A secret vote's null ballots. */
  invalid: number;
  majority: Majority;
  result: VoteResult;
  method: VoteMethod;
  /** An assent nobody objected to when unanimity was asked. */
  unanimous: boolean;
  /**
   * The figure and base a rejection fell short of (rejectionBase), resolved
   * from the assembly's denominator when the vote is read; null otherwise.
   */
  rejectionBase: RejectionBase | null;
  recordedAt: Date;
}

export interface ExportDocumentMeta {
  title: string;
  reference: string | null;
  kind: DocumentKind;
  format: DocumentFormat;
  /** Acronym of the proponent member. */
  proponent: string | null;
  fileName: string | null;
  /** Hierarchical number of the agenda item, e.g. "3.1". */
  agendaNumbering: string | null;
  agendaTitle: string | null;
  finalVote: ExportVote | null;
  /**
   * Passages its approved text leaves pending conciliation (user's
   * decisions of 2026-11-21): the codes of the amendments that collide in
   * each and its first block in the text (null when it deletes them all).
   * Entries with `unapplied` are approved amendments the text could not
   * apply (user's decision of 2026-12-09): `blockId` null, one code each.
   */
  pendingConciliation?: {
    blockId: string | null;
    codes: string[];
    unapplied?: true;
  }[];
  /**
   * A text the platform writes itself (`documents.generated`): the acta de
   * acuerdos carries its own approval as its last agreement and the
   * association's name down the band, as CREUP's record does.
   */
  generated?: "agreements_record" | null;
}

export interface ExportAnnexRow {
  id: string;
  /** "12 · CEUM 4" */
  displayCode: string;
  /** Member acronyms. */
  authors: string[];
  kind: AmendmentKind;
  status: AmendmentStatus;
  admission: AdmissionStatus;
  late: boolean;
  approvalMethod: ApprovalMethod | null;
  vote:
    | (Pick<
        ExportVote,
        "inFavor" | "against" | "abstentions" | "blank" | "method"
      > & {
        /** Its option in a vote between alternatives, and its votes. */
        alternative?: { option: string; count: number };
      })
    | null;
  /** Codes of the parents of a transactional. */
  sourceCodes: string[];
  /** Codes of the transactionals that absorbed this amendment. */
  transactedInto: string[];
  /**
   * Approved but not incorporated into the annotated text: the codes it
   * collides with, or an empty array when it no longer fits the base.
   */
  conflict: string[] | null;
  /** Codes of the approved deletions that leave its changes without effect. */
  supersededBy: string[];
  /**
   * The passage it shares with other approved amendments: the Mesa worded
   * it, or the wording is still pending (the text carries a proposal).
   */
  passage: { status: "worded" | "pending"; with: string[] } | null;
}

export type CleanSource = "consolidated" | "base" | "working";

export type ExportBody =
  | { variant: "clean"; source: CleanSource; blocks: Block[] }
  | {
      variant: "annotated";
      blocks: ConsolidatedBlock[];
      /** Superscript code by amendment id. */
      codes: Record<string, string>;
      /** The Mesa's wordings in the text: their changes read «Mesa». */
      wordingIds?: string[];
      annex: ExportAnnexRow[];
    };

export interface DocumentExportData {
  assembly: ExportAssembly;
  document: ExportDocumentMeta;
  body: ExportBody;
  generatedAt: Date;
  /** The images its text shows, by asset id. */
  images?: Record<string, ExportImage>;
  /**
   * The PDF made to be signed (agreementsSigning.ts): the visible signature
   * of whoever certifies, drawn above their name. Without it the space
   * stays blank.
   */
  signature?: ExportImage | null;
  /**
   * An approved acta prepared to be signed (user's decision of 2026-11-26):
   * the closing the acta de acuerdos ends with (signatureClosingBlocks),
   * worded for whoever certifies, follows its text in this PDF only.
   */
  signingClosing?: {
    name: string;
    office: string | null;
    formula: string;
  } | null;
}

export interface ExportAgendaNode {
  /** Null for an item that is not in the agenda for everyone: no number. */
  numbering: string | null;
  title: string;
  /** Printed as `agendaHiddenTitle`: the title is an unpublished document's. */
  titleHidden?: boolean;
  description: string | null;
  documents: { title: string; reference: string | null; kind: DocumentKind }[];
  children: ExportAgendaNode[];
}

export interface AssemblyDocumentEntry {
  meta: ExportDocumentMeta;
  /** Null for uploaded PDFs. */
  source: Exclude<CleanSource, "working"> | null;
  blocks: Block[];
}

export interface AssemblyExportData {
  assembly: ExportAssembly;
  agenda: ExportAgendaNode[];
  /** Published documents in agenda order. */
  documents: AssemblyDocumentEntry[];
  generatedAt: Date;
  /** The images their texts show, by asset id. */
  images?: Record<string, ExportImage>;
}

// Layout ----------------------------------------------------------------

const PAGE_MARGINS = TEMPLATE_MARGINS;

/**
 * Raleway's "fi"/"fl" ligatures have no Unicode mapping in the embedded
 * font, so the text layer would read "fnal" when copied, searched or read
 * aloud. fontkit drops a feature only when given the object form, which
 * pdfmake forwards untouched although its typings only list the array.
 */
const NO_LIGATURES = { liga: false, clig: false } as unknown as NonNullable<
  Style["fontFeatures"]
>;

const STYLES = {
  ...CONTENT_STYLES,
  // The template's title: Raleway Bold 22 pt in burgundy.
  // The approval line under the title.
  voteLine: { fontSize: 11, lineHeight: 1.15, color: "#1f1f1f" },
  // The title of a positioning's index, on the page after its cover.
  indexTitle: {
    fontSize: 13,
    bold: true,
    color: CREUP_RED,
    alignment: "center",
    margin: [0, 18, 0, 12],
  },
  docTitle: {
    fontSize: 22,
    bold: true,
    color: CREUP_RED,
    lineHeight: 1,
    margin: [0, 6, 0, 8],
  },
  // The cover of a positioning.
  coverTitle: {
    fontSize: 28,
    bold: true,
    color: CREUP_RED,
    alignment: "center",
    lineHeight: 1.05,
    margin: [0, 120, 0, 0],
  },
  meta: { fontSize: 10, color: "#333333", margin: [0, 0, 0, 1] },
  note: {
    fontSize: 9.5,
    italics: true,
    color: MUTED_GREY,
    margin: [0, 2, 0, 2],
  },
  sectionTitle: {
    fontSize: 14,
    bold: true,
    color: CREUP_RED,
    margin: [0, 0, 0, 12],
  },
  linksTitle: {
    fontSize: 10,
    bold: true,
    color: CREUP_RED,
    margin: [0, 12, 0, 4],
  },
  legend: { fontSize: 9.5, color: "#333333", margin: [0, 0, 0, 1] },
  // The template's tables: a burgundy header row in white bold.
  tableHeader: {
    fontSize: 9.5,
    bold: true,
    color: "#ffffff",
    fillColor: CREUP_RED,
  },
  tableCell: { fontSize: 9.5 },
  coverLabel: {
    fontSize: 30,
    bold: true,
    color: CREUP_RED,
    margin: [0, 140, 0, 6],
  },
  coverType: { fontSize: 15, color: "#333333", margin: [0, 0, 0, 18] },
  coverMeta: { fontSize: 11, color: "#333333", margin: [0, 0, 0, 4] },
  agendaItem: { fontSize: 11, margin: [0, 5, 0, 1] },
  agendaDescription: {
    fontSize: 9.5,
    color: MUTED_GREY,
    margin: [0, 0, 0, 1],
  },
  agendaDocument: { fontSize: 10, color: "#333333" },
} satisfies TDocumentDefinitions["styles"];

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * "3 de 12" with the numbers in bold, as the template's footer has it. The
 * numbers stay as marks (private-use characters) that the footer's page
 * function fills in on every page (pdfSerial.ts).
 */
function pageCount(t: Translate): ContentText[] {
  return t("footer.page", { page: PAGE_NUMBER_MARK, total: PAGE_TOTAL_MARK })
    .split(new RegExp(`(${PAGE_NUMBER_MARK}|${PAGE_TOTAL_MARK})`))
    .filter(Boolean)
    .map((part) =>
      part === PAGE_NUMBER_MARK || part === PAGE_TOTAL_MARK
        ? { text: part, bold: true }
        : { text: part },
    );
}

/**
 * The band or the watermark: drawn here with the brand's font when it has
 * one (the tests'), left to the render process as a placeholder when it has
 * not (the export worker's, brandOutline.ts), and a band without its label
 * without a letterhead.
 */
function brandOutline(
  spec: BrandOutlineSpec,
  brand: ExportBrand | undefined,
): Content {
  if (brand && !brand.labelFont) {
    return { [PDF_OUTLINE_KEY]: spec } as unknown as Content;
  }
  const node: BrandOutlineNode = brandOutlineNode(
    spec,
    brand?.labelFont ?? null,
    BRAND_OUTLINE_GEOMETRY,
    brandTextOutline,
  );
  return node as Content;
}

/**
 * The template's letterhead: logos in the header (or the name in text when
 * the worker has no brand files), the "internal document" band down the
 * left edge, and the website, email and page count in the footer.
 */
export function pdfFrame(input: {
  locale: ExportLocale;
  t: Translate;
  assembly: ExportAssembly;
  title: string;
  content: Content[];
  brand?: ExportBrand;
  /** What the band down the left edge says; null for a page without one. */
  bandLabel: string | null;
  /** The first page is a cover: no letterhead, and pages count from the next. */
  cover?: boolean;
  /** A draft's watermark ("BORRADOR"). */
  watermark?: string;
}): TDocumentDefinitions {
  const { locale, t, assembly, brand } = input;
  const band =
    input.bandLabel === null
      ? null
      : brandOutline({ kind: "band", label: input.bandLabel }, brand);
  // Drawn as outlines with the letterhead's font; without the letterhead,
  // pdfmake's own (text) watermark stands in.
  const watermark =
    input.watermark && brand
      ? brandOutline({ kind: "watermark", label: input.watermark }, brand)
      : null;
  const coverFirst = input.cover === true;
  // On the cover (`cover`) and on every other page (`page`); pages count
  // from the one after the cover.
  const perPage = <T>(cover: Content | null, page: Content | null): T =>
    pdfFunction<T>({
      kind: "page",
      coverFirst,
      firstPage: coverFirst ? 1 : 0,
      cover: coverFirst ? cover : null,
      page,
    });
  return {
    content: input.content,
    styles: STYLES,
    defaultStyle: { font: "Raleway", fontSize: 11, fontFeatures: NO_LIGATURES },
    pageSize: "A4",
    pageMargins: PAGE_MARGINS,
    // The document's language is its text's, which is always Spanish; the
    // export locale only translates the labels around it.
    language: EXPORT_INTL_LOCALES.es,
    displayTitle: true,
    info: {
      title: input.title,
      author: "CREUP",
      subject: formatAssemblyOrdinal(assembly, locale),
      creator: "CREUP",
    },
    ...(brand
      ? {
          images: {
            creupLogo: `data:image/png;base64,${brand.creupLogoPng.toString("base64")}`,
            esuLogo: `data:image/png;base64,${brand.esuLogoPng.toString("base64")}`,
          },
        }
      : {}),
    background: perPage<DynamicBackground>(coverBackground(brand), {
      stack: [...(watermark ? [watermark] : []), ...(band ? [band] : [])],
    }),
    header: perPage<DynamicContent>(
      null,
      brand
        ? {
            stack: [
              {
                image: "creupLogo",
                width: LOGOS.creup.width,
                absolutePosition: { x: LOGOS.creup.x, y: LOGOS.creup.y },
              },
              {
                image: "esuLogo",
                width: LOGOS.esu.width,
                absolutePosition: { x: LOGOS.esu.x, y: LOGOS.esu.y },
              },
            ],
          }
        : {
            text: "CREUP",
            bold: true,
            fontSize: 22,
            color: BRAND_RED,
            margin: [LOGOS.creup.x, LOGOS.creup.y + 8, 0, 0],
          },
    ),
    footer: perPage<DynamicContent>(null, {
      columns: [
        { text: "", width: "*" },
        {
          text: [
            {
              text: CONTACT.web.text,
              link: CONTACT.web.href,
              decoration: "underline",
            },
            " – ",
            {
              text: CONTACT.email.text,
              link: CONTACT.email.href,
              decoration: "underline",
            },
          ],
          width: "auto",
        },
        {
          text: pageCount(t),
          alignment: "right",
          width: "*",
        },
      ],
      columnGap: 12,
      color: BRAND_RED,
      fontSize: 11,
      margin: [PAGE_MARGINS[0], 28, PAGE_MARGINS[2], 0],
    }),
  };
}

/**
 * The cover's lower half, after CREUP's positioning template: the logo
 * centred, a burgundy rule across the page, and a burgundy band with the
 * website and email in white.
 */
function coverBackground(brand?: ExportBrand): Content {
  const logoX = (PAGE_WIDTH - COVER.logo.width) / 2;
  return {
    stack: [
      ...(brand
        ? [
            {
              image: "creupLogo",
              width: COVER.logo.width,
              absolutePosition: { x: logoX, y: COVER.logo.y },
            },
          ]
        : []),
      {
        canvas: [
          {
            type: "line",
            x1: 0,
            y1: COVER.rule.y,
            x2: PAGE_WIDTH,
            y2: COVER.rule.y,
            lineWidth: COVER.rule.width,
            lineColor: BRAND_RED,
          },
          {
            type: "rect",
            x: 0,
            y: COVER.band.y,
            w: PAGE_WIDTH,
            h: COVER.band.height,
            color: BRAND_RED,
          },
        ],
        absolutePosition: { x: 0, y: 0 },
      },
      {
        text: [
          { text: CONTACT.web.text, link: CONTACT.web.href },
          " - ",
          { text: CONTACT.email.text, link: CONTACT.email.href },
        ],
        color: "#ffffff",
        bold: true,
        fontSize: 13,
        alignment: "center",
        absolutePosition: { x: 0, y: COVER.band.y + 6 },
      },
    ],
  };
}

// Shared sections ---------------------------------------------------------

/** The language of official text (the approval line), whatever the PDF's. */
const OFFICIAL_LOCALE: ExportLocale = "es";

function documentHeaderRight(meta: ExportDocumentMeta): string {
  return meta.reference ? `${meta.title} · ${meta.reference}` : meta.title;
}

function voteCounts(
  vote: Pick<
    ExportVote,
    "inFavor" | "against" | "abstentions" | "blank" | "method"
  >,
  t: Translate,
): string {
  return t(voteTextKey("voteCounts", vote.method), {
    inFavor: vote.inFavor,
    against: vote.against,
    abstentions: vote.abstentions,
    blank: vote.blank,
  });
}

/**
 * The counts a rejection prints: a secret vote's null ballots too, when
 * there were any (ENM-6); the approval line keeps voteCounts.
 */
function rejectionCounts(vote: ExportVote, t: Translate): string {
  if (vote.method === "secret" && vote.invalid > 0) {
    return t("voteCountsSecretInvalid", {
      inFavor: vote.inFavor,
      against: vote.against,
      blank: vote.blank,
      invalid: vote.invalid,
    });
  }
  return voteCounts(vote, t);
}

/**
 * The line under the title that says how the final vote went. It stands
 * for the template's approval line (fillApprovalLines), so it is official
 * text and reads in Spanish in a PDF of any language (user's decision of
 * 2026-12-02), as the filled approval line does. A rejection names the
 * figure and base it fell short of (rejectionBase) and a secret vote's
 * null ballots.
 */
export function finalVoteText(
  meta: ExportDocumentMeta,
  assembly: ExportAssembly,
): string | null {
  const vote = meta.finalVote;
  if (!vote) return null;
  const t = createTranslator(OFFICIAL_LOCALE);
  const rejected = vote.result !== "approved";
  const params = {
    assembly: formatAssemblyOrdinal(assembly, OFFICIAL_LOCALE),
    date: formatExportDate(vote.recordedAt, OFFICIAL_LOCALE),
    majority: t(`majorities.${vote.majority}`),
    counts: rejected ? rejectionCounts(vote, t) : voteCounts(vote, t),
  };
  if (rejected) {
    const base = vote.rejectionBase;
    return base
      ? t(
          base.of === "present"
            ? "finalVote.rejectedOfPresent"
            : "finalVote.rejectedOfValid",
          {
            ...params,
            threshold: base.threshold,
            denominator: base.denominator,
          },
        )
      : t("finalVote.rejected", params);
  }
  // An assent counts nothing: it reads as the approval line does
  // (approvedBy in approvalLine.ts), unanimity once nobody objected to it.
  const key =
    vote.method !== "assent"
      ? "finalVote.approved"
      : vote.unanimous
        ? "finalVote.unanimous"
        : "finalVote.assent";
  return t(key, params);
}

function finalVoteLine(
  meta: ExportDocumentMeta,
  assembly: ExportAssembly,
): Content | null {
  const text = finalVoteText(meta, assembly);
  // As CREUP's templates write it under the title: the text's own size,
  // not bold (user's decisions of 2026-11-26).
  return text ? { text, style: "voteLine", margin: [0, 2, 0, 1] } : null;
}

/** «E3 y E5», as the locale joins a list. */
function joinCodes(codes: readonly string[], locale: ExportLocale): string {
  return new Intl.ListFormat(EXPORT_INTL_LOCALES[locale], {
    style: "long",
    type: "conjunction",
  }).format(codes);
}

/**
 * «Aprobado pendiente de conciliar las enmiendas E3 y E5», then «Aprobado
 * pendiente de incorporar al texto E7.»: the text is not final while a
 * passage waits for its wording or an approved amendment it could not apply
 * waits for a correction of form.
 */
function pendingConciliationText(
  meta: ExportDocumentMeta,
  locale: ExportLocale,
  t: Translate,
): string | null {
  const pending = meta.pendingConciliation ?? [];
  const passages = pending.filter((entry) => !entry.unapplied);
  const unapplied = pending
    .filter((entry) => entry.unapplied)
    .flatMap((entry) => entry.codes);
  if (
    (passages.length === 0 && unapplied.length === 0) ||
    meta.finalVote?.result !== "approved"
  ) {
    return null;
  }
  const sentences: string[] = [];
  if (passages.length > 0) {
    sentences.push(
      t("pendingConciliation.heading", {
        passages: passages
          .map((passage) => joinCodes(passage.codes, locale))
          .join("; "),
      }),
    );
  }
  if (unapplied.length > 0) {
    sentences.push(
      t("pendingConciliation.unapplied", {
        codes: joinCodes(unapplied, locale),
      }),
    );
  }
  return sentences.join(" ");
}

function pendingConciliationLine(
  meta: ExportDocumentMeta,
  locale: ExportLocale,
  t: Translate,
): Content | null {
  const text = pendingConciliationText(meta, locale, t);
  return text
    ? {
        text,
        style: "meta",
        bold: true,
        color: CREUP_RED,
        margin: [0, 0, 0, 1],
      }
    : null;
}

/**
 * Whether a clean text prints the final vote's line under its title: not
 * when the template's approval line was filled in (`filled`, from
 * fillApprovalLines) nor in a text the platform writes, whose own lines
 * say it.
 */
export function printsFinalVoteLine(
  meta: ExportDocumentMeta,
  filled: number,
): boolean {
  return filled === 0 && !meta.generated;
}

/**
 * The lines the clean PDF prints under a text's title, as its Word file
 * writes them (docxWriter.ts, `lead`): how the final vote went, when
 * printsFinalVoteLine, and the passages left pending conciliation (marked
 * `strong`, as the PDF's bold burgundy line).
 */
export function documentLeadLines(
  meta: ExportDocumentMeta,
  assembly: ExportAssembly,
  filled: number,
  locale: ExportLocale,
  t: Translate,
): { text: string; strong?: true }[] {
  const lines: { text: string; strong?: true }[] = [];
  const vote = printsFinalVoteLine(meta, filled)
    ? finalVoteText(meta, assembly)
    : null;
  if (vote) lines.push({ text: vote });
  const pending = pendingConciliationText(meta, locale, t);
  if (pending) lines.push({ text: pending, strong: true });
  return lines;
}

/** The note that opens each pending passage in the clean text. */
export function pendingConciliationNotes(
  meta: ExportDocumentMeta,
  locale: ExportLocale,
  t: Translate,
): Map<string, string> {
  const notes = new Map<string, string>();
  if (meta.finalVote?.result !== "approved") return notes;
  for (const passage of meta.pendingConciliation ?? []) {
    // An unapplied amendment has no block (blockId null): only the lead
    // line says it.
    if (!passage.blockId || notes.has(passage.blockId)) continue;
    notes.set(
      passage.blockId,
      t("pendingConciliation.passage", {
        codes: joinCodes(passage.codes, locale),
      }),
    );
  }
  return notes;
}

function documentHeading(input: {
  meta: ExportDocumentMeta;
  assembly: ExportAssembly;
  locale: ExportLocale;
  t: Translate;
  /** False when a cover page already shows the title. */
  title?: boolean;
  /** False when the text's own approval line already says it. */
  vote?: boolean;
  outlineId?: string;
  pageBreak?: boolean;
}): Content[] {
  const { meta, assembly, locale, t } = input;
  const lines: Content[] = [];
  if (input.title !== false) {
    // pdfmake reads `id` to nest bookmarks under it; its typings omit it here.
    const title: ContentText & { id?: string } = {
      text: meta.title || t("untitled"),
      style: "docTitle",
    };
    if (input.outlineId) {
      title.id = input.outlineId;
      title.outline = true;
      title.outlineText = truncate(meta.title || t("untitled"), 120);
    }
    if (input.pageBreak) title.pageBreak = "before";
    lines.push(title);
  }
  const vote = input.vote === false ? null : finalVoteLine(meta, assembly);
  if (vote) lines.push(vote);
  // Never as the final text while a passage waits (even when the text's
  // own approval line says it was approved).
  const pending = pendingConciliationLine(meta, locale, t);
  if (pending) lines.push(pending);
  if (lines.length === 0) return [];
  // The text starts after a paragraph's worth of space.
  return [{ stack: lines, margin: [0, 0, 0, 16] }];
}

/**
 * The cover of a positioning: its title in capitals, a third of the way down.
 * The logo, rule and contact band under it are drawn by the frame.
 */
function coverTitle(
  meta: ExportDocumentMeta,
  locale: ExportLocale,
  t: Translate,
): Content {
  const text = meta.title || t("untitled");
  return {
    text: text.toLocaleUpperCase(EXPORT_INTL_LOCALES[locale]),
    style: "coverTitle",
    outline: true,
    outlineText: truncate(text, 120),
    pageBreak: "after",
  };
}

function linksSection(links: LinkRegistry, t: Translate): Content[] {
  const list = linksToPdf(links);
  return list ? [{ text: t("links.title"), style: "linksTitle" }, list] : [];
}

/**
 * The text as its PDF shows it: the template's approval line filled in from
 * the final vote that approved it, or left out while nothing is approved
 * (shared/utils/content/approvalLine.ts).
 */
function withApprovalLine(
  blocks: Block[],
  meta: ExportDocumentMeta,
  assembly: ExportAssembly,
): { blocks: Block[]; filled: number } {
  const vote = meta.finalVote;
  return fillApprovalLines(
    blocks,
    vote?.result === "approved"
      ? {
          assembly: { number: assembly.number, type: assembly.type },
          vote,
        }
      : null,
  );
}

function cleanBody(
  blocks: Block[],
  ctx: PdfContentContext,
  t: Translate,
  /** Notes opening the passages pending conciliation, by block id. */
  notes?: ReadonlyMap<string, string>,
): Content[] {
  if (blocks.length === 0) return [{ text: t("emptyDocument"), style: "note" }];
  return blocksToPdf(blocks, ctx, notes);
}

/** The id of the index a text opens with (PdfContentContext.tocId). */
const INDEX_ID = "index";

/** A heading the index lists: levels 1 to 3 and annexes, with text. */
function isIndexEntry(block: Block): boolean {
  return (
    block.type === "heading" &&
    !block.cell &&
    block.text.trim() !== "" &&
    (block.annex === true || (block.level ?? 1) <= 3)
  );
}

/**
 * Whether a text of `kind` opens with an index: a kind that has one
 * (hasIndex) and at least two headings to list among all its blocks,
 * annexes included. The clean PDF and the signed one (agreementsRecordBody)
 * both decide with it, on the same blocks, so their pages match and the
 * web's «pág. N» marks, read from the clean one, hold for the signed one.
 */
function opensWithIndex(blocks: readonly Block[], kind: DocumentKind): boolean {
  return hasIndex(kind) && blocks.filter(isIndexEntry).length >= 2;
}

/**
 * The text of a kind that opens with an index (hasIndex; user's decisions
 * of 2026-11-26), as CREUP's templates lay it out: the approval and
 * modification lines a regulation's text opens with, the index of its
 * headings with their pages (a pdfmake `toc`: level 1 and annexes in
 * burgundy and bold, level 2 in bold, level 3 plain, each further in), and
 * the text from a new page. A positioning's index, on the page after its
 * cover, has a title of its own («ÍNDICE»). A text with fewer than two
 * headings to list has no index.
 */
function indexedBody(
  blocks: Block[],
  ctx: PdfContentContext,
  t: Translate,
  kind: DocumentKind,
  cover: boolean,
  notes?: ReadonlyMap<string, string>,
  /**
   * Decided already (opensWithIndex) on a longer text these blocks begin:
   * a signed text's, whose annexes come after its closing.
   */
  withIndex = opensWithIndex(blocks, kind),
): Content[] {
  if (!withIndex) return cleanBody(blocks, ctx, t, notes);
  // The template's header a regulation keeps (its title again and its
  // approval and modification lines): up to the last such line before the
  // first heading, among the text's first blocks.
  let lead = 0;
  for (let at = 0; at < Math.min(blocks.length, 12); at++) {
    const block = blocks[at]!;
    if (block.type === "heading" || block.cell) break;
    if (isApprovalLine(block.text)) lead = at + 1;
  }
  const indexed: PdfContentContext = { ...ctx, tocId: INDEX_ID };
  const head =
    lead > 0 ? blocksToPdf(blocks.slice(0, lead), indexed, notes) : [];
  const rest = blocksToPdf(blocks.slice(lead), indexed, notes, true);
  const first = rest[0];
  if (first && typeof first === "object" && !Array.isArray(first)) {
    (first as { pageBreak?: string }).pageBreak = "before";
  }
  const index: Content = {
    toc: {
      id: INDEX_ID,
      ...(cover
        ? {
            title: {
              text: t("index").toLocaleUpperCase("es-ES"),
              style: "indexTitle",
            },
          }
        : {}),
    },
    margin: [0, 4, 0, 0],
  };
  return [...head, index, ...rest];
}

/** The height kept for the visible signature, in points. */
const SIGNATURE_HEIGHT = 72;
/** The widest the signature is drawn, in points. */
const SIGNATURE_WIDTH = 200;
const SIGNATURE_IMAGE_KEY = "record-signature";

/** The height pdfmake gives the signature fitted in its box, in points. */
function fittedSignatureHeight(signature: ExportImage): number {
  if (!(signature.width > 0 && signature.height > 0)) return SIGNATURE_HEIGHT;
  return Math.min(
    SIGNATURE_HEIGHT,
    (SIGNATURE_WIDTH * signature.height) / signature.width,
  );
}

/**
 * The acta de acuerdos' text: its agreements as any text, then its closing
 * formula, the signature and the name and office of whoever certifies
 * (RECORD_CLOSING_BLOCK_IDS) in one unbreakable stack, so the signature is
 * never left alone at the top of a page nor the office cut in two. The
 * signature is the image when there is one, else blank space of its height
 * for the visible digital signature. The closing is short, so keeping it
 * whole never clips anything.
 */
function agreementsRecordBody(
  blocks: Block[],
  ctx: PdfContentContext,
  t: Translate,
  signature: ExportImage | null | undefined,
  /** A signed document whose kind opens with an index keeps it. */
  index?: { kind: DocumentKind; cover: boolean },
  /** Notes opening the passages pending conciliation, as cleanBody's. */
  notes?: ReadonlyMap<string, string>,
): Content[] {
  const closingIds = new Set<string>(RECORD_CLOSING_BLOCK_IDS);
  const roomIds = new Set<string>(RECORD_SIGNATURE_ROOM_IDS);
  const body: Block[] = [];
  const closing: Block[] = [];
  // What follows the closing: an acta's annexes (Block.annex), after the
  // signature as in CREUP's actas (user's decisions of 2026-11-26).
  const annexes: Block[] = [];
  for (const block of blocks) {
    // The signature's own room below stands for the web text's blank lines.
    if (RECORD_SIGNATURE_SPACER.test(block.id) || roomIds.has(block.id)) {
      continue;
    }
    if (closingIds.has(block.id)) closing.push(block);
    else (closing.length > 0 ? annexes : body).push(block);
  }
  // Decided on the whole text, annexes included, as the clean PDF does.
  const indexed =
    index !== undefined && opensWithIndex([...body, ...annexes], index.kind);
  const content =
    body.length === 0
      ? []
      : indexed
        ? indexedBody(body, ctx, t, index.kind, index.cover, notes, true)
        : blocksToPdf(body, ctx, notes);
  if (closing.length === 0) {
    return content.length > 0 ? content : cleanBody([], ctx, t);
  }
  // The closing carries no page tags: a stack moved whole to the next page
  // would leave them on the page it was first laid on.
  const closingCtx: PdfContentContext = { ...ctx, pageTags: undefined };
  const [formula, ...signer] = closing;
  const before =
    formula?.id === "ar-closing" ? blocksToPdf([formula], closingCtx) : [];
  const after = blocksToPdf(
    formula?.id === "ar-closing" ? signer : closing,
    closingCtx,
  );
  // The image takes the blank space's height whatever its shape (pdfmake's
  // `fit` scales it to the box), so the PDF with it and the one without lay
  // out the same pages. The blank space is an empty canvas, which takes only
  // its margin: an empty text would add a line of its own.
  const mark: Content = signature
    ? {
        image: SIGNATURE_IMAGE_KEY,
        fit: [SIGNATURE_WIDTH, SIGNATURE_HEIGHT],
        alignment: "center",
        margin: [
          0,
          0,
          0,
          6 + SIGNATURE_HEIGHT - fittedSignatureHeight(signature),
        ],
      }
    : { canvas: [], margin: [0, 0, 0, SIGNATURE_HEIGHT + 6] };
  content.push({ stack: [...before, mark, ...after], unbreakable: true });
  if (annexes.length > 0) {
    content.push(
      ...blocksToPdf(
        annexes,
        indexed ? { ...ctx, tocId: INDEX_ID } : ctx,
        notes,
        true,
      ),
    );
  }
  return content;
}

/**
 * A signed text with the closing of its signing (signatureClosingBlocks)
 * where it is signed: before its annexes (annexStart), else at its end.
 */
function withClosingBeforeAnnexes(blocks: Block[], closing: Block[]): Block[] {
  const at = annexStart(blocks);
  return [...blocks.slice(0, at), ...closing, ...blocks.slice(at)];
}

// Annex -------------------------------------------------------------------

function outcomeLabel(row: ExportAnnexRow, t: Translate): string {
  switch (row.status) {
    case "submitted":
      return row.admission === "pending"
        ? t("amendmentStatuses.pendingAdmission")
        : t("amendmentStatuses.admitted");
    case "approved":
      return row.approvalMethod
        ? t("amendmentStatuses.approvedBy", {
            method: t(`approvalMethods.${row.approvalMethod}`),
          })
        : t("amendmentStatuses.approved");
    case "transacted":
      return row.transactedInto.length > 0
        ? t("amendmentStatuses.transactedInto", {
            codes: row.transactedInto.join(", "),
          })
        : t("amendmentStatuses.transacted");
    default:
      return t(`amendmentStatuses.${row.status}`);
  }
}

function annexRow(row: ExportAnnexRow, t: Translate): TableCell[] {
  const kind: Content[] = [t(`amendmentKinds.${row.kind}`)];
  if (row.sourceCodes.length > 0) {
    kind.push({
      text: t("annex.sources", { codes: row.sourceCodes.join(", ") }),
      color: MUTED_GREY,
    });
  }

  const outcome: Content[] = [outcomeLabel(row, t)];
  if (row.late) outcome.push({ text: t("annex.late"), color: MUTED_GREY });
  if (row.conflict) {
    outcome.push({
      text:
        row.conflict.length > 0
          ? t("annex.notApplied", { codes: row.conflict.join(", ") })
          : t("annex.notAppliedInvalid"),
      color: CREUP_RED,
    });
  }
  if (row.supersededBy.length > 0) {
    outcome.push({
      text: t("annex.supersededBy", { codes: row.supersededBy.join(", ") }),
      color: MUTED_GREY,
    });
  }
  if (row.passage) {
    outcome.push({
      text: t(
        row.passage.status === "worded"
          ? "annex.worded"
          : "annex.wordingPending",
        { codes: row.passage.with.join(", ") },
      ),
      color: row.passage.status === "worded" ? MUTED_GREY : CREUP_RED,
    });
  }

  return [
    { text: row.displayCode, bold: true, style: "tableCell" },
    { text: row.authors.join(", ") || "-", style: "tableCell" },
    { stack: kind, style: "tableCell" },
    { stack: outcome, style: "tableCell" },
    {
      text: row.vote?.alternative
        ? t("alternativeOption", {
            option: row.vote.alternative.option,
            count: row.vote.alternative.count,
          })
        : row.vote
          ? `${row.vote.inFavor} / ${row.vote.against} / ${thirdCount(row.vote)}`
          : "-",
      alignment: "center",
      style: "tableCell",
    },
  ];
}

function annexSection(rows: ExportAnnexRow[], t: Translate): Content[] {
  const title: ContentText = {
    text: t("annex.title"),
    style: "sectionTitle",
    pageBreak: "before",
    outline: true,
    outlineText: t("annex.title"),
  };
  if (rows.length === 0)
    return [title, { text: t("annex.empty"), style: "note" }];

  const header: TableCell[] = [
    t("annex.code"),
    t("annex.authors"),
    t("annex.kind"),
    t("annex.outcome"),
    t("annex.votes"),
  ].map((text) => ({ text, style: "tableHeader" }));

  return [
    title,
    {
      table: {
        headerRows: 1,
        dontBreakRows: true,
        widths: ["auto", 62, 80, "*", 58],
        body: [header, ...rows.map((row) => annexRow(row, t))],
      },
      layout: TEMPLATE_TABLE_LAYOUT,
    },
  ];
}

function legendSection(t: Translate): Content[] {
  return [
    {
      text: [
        {
          text: t("legend.inserted.sample"),
          decoration: "underline",
          decorationColor: CREUP_RED,
        },
        `: ${t("legend.inserted.text")}`,
      ],
      style: "legend",
    },
    {
      text: [
        {
          text: t("legend.removed.sample"),
          decoration: "lineThrough",
          decorationColor: MUTED_GREY,
          color: MUTED_GREY,
        },
        `: ${t("legend.removed.text")}`,
      ],
      style: "legend",
    },
    {
      text: [
        {
          text: t("legend.formatted.sample"),
          decoration: "underline",
          decorationStyle: "dotted",
          decorationColor: CREUP_RED,
        },
        `: ${t("legend.formatted.text")}`,
      ],
      style: "legend",
    },
    { text: t("legend.code"), style: "legend", margin: [0, 0, 0, 8] },
  ];
}

// Public builders ---------------------------------------------------------

/** How a PDF lays its text out, from the reader's preferences. */
export interface PdfLayoutOptions {
  /** Running text justified (the default) or aligned to the left. */
  justified?: boolean;
}

/** Clean or annotated export of one document. */
export function buildDocumentPdf(
  data: DocumentExportData,
  locale: ExportLocale,
  brand?: ExportBrand,
  /**
   * `pageTags`: tags each block of a clean text with its id, for the pages
   * the render process reads back (pageMap.ts); the PDF comes out the same.
   * `justified`: the reader's preference, justified unless false.
   */
  options: PdfLayoutOptions & { pageTags?: boolean } = {},
): TDocumentDefinitions {
  const t = createTranslator(locale);
  const { assembly, document: meta, body } = data;
  const links = new LinkRegistry();
  const ctx: PdfContentContext = {
    links,
    outline: {},
    images: data.images,
    justify: options.justified !== false,
    ...(options.pageTags ? { pageTags: new Set<string>() } : {}),
  };
  const cover = hasCover(meta.kind);
  const draft = body.variant === "clean" && body.source === "working";

  const content: Content[] = cover ? [coverTitle(meta, locale, t)] : [];
  const clean =
    body.variant === "clean"
      ? withApprovalLine(body.blocks, meta, assembly)
      : null;
  const heading = documentHeading({
    meta,
    assembly,
    locale,
    t,
    title: !cover,
    vote: printsFinalVoteLine(meta, clean?.filled ?? 0),
  });
  if (body.variant === "clean") {
    content.push(
      ...heading,
      ...(meta.generated === "agreements_record" || data.signingClosing
        ? agreementsRecordBody(
            data.signingClosing
              ? withClosingBeforeAnnexes(
                  clean?.blocks ?? body.blocks,
                  signatureClosingBlocks(
                    data.signingClosing.name,
                    data.signingClosing.office,
                    data.signingClosing.formula,
                  ),
                )
              : (clean?.blocks ?? body.blocks),
            ctx,
            t,
            data.signature,
            data.signingClosing ? { kind: meta.kind, cover } : undefined,
            body.source === "consolidated"
              ? pendingConciliationNotes(meta, locale, t)
              : undefined,
          )
        : indexedBody(
            clean?.blocks ?? body.blocks,
            ctx,
            t,
            meta.kind,
            cover,
            body.source === "consolidated"
              ? pendingConciliationNotes(meta, locale, t)
              : undefined,
          )),
      ...linksSection(links, t),
    );
  } else {
    const conflicting = body.annex.filter((row) => row.conflict);
    content.push(...heading, ...legendSection(t));
    if (conflicting.length > 0) {
      content.push({
        text: t("conflicts", {
          codes: conflicting.map((row) => row.displayCode).join(", "),
        }),
        style: "note",
        color: CREUP_RED,
        margin: [0, 0, 0, 8],
      });
    }
    content.push(
      ...(body.blocks.length === 0
        ? [{ text: t("emptyDocument"), style: "note" }]
        : annotatedToPdf(body.blocks, {
            ...ctx,
            codeOf: (id) =>
              body.codes[id] ??
              (body.wordingIds?.includes(id) ? t("mesaCode") : "?"),
            formatLabel: createFormatLabeller(locale),
          })),
      ...linksSection(links, t),
      ...annexSection(body.annex, t),
    );
  }

  const definition = pdfFrame({
    locale,
    t,
    assembly,
    title: documentHeaderRight(meta),
    content,
    brand,
    // The record is content: the association's name, in Spanish always.
    bandLabel:
      meta.generated || bandNamesAssociation(meta.kind)
        ? CREUP_LEGAL.name
        : t(`band.${bandLabelKey(meta.kind)}`),
    cover,
    watermark: draft ? t("watermarkDraft") : undefined,
  });
  withContentImages(definition, data.images);
  if (
    data.signature &&
    (meta.generated === "agreements_record" || data.signingClosing)
  ) {
    definition.images = {
      ...definition.images,
      [SIGNATURE_IMAGE_KEY]: data.signature.dataUrl,
    };
  }
  // Keeps headings with the text that follows them.
  definition.pageBreakBefore = pdfFunction<
    NonNullable<TDocumentDefinitions["pageBreakBefore"]>
  >({ kind: "keepHeadingWithNext" });
  if (draft && !brand) {
    definition.watermark = {
      text: t("watermarkDraft"),
      color: CREUP_RED,
      opacity: 0.07,
      bold: true,
    };
  }
  return definition;
}

function agendaContent(
  nodes: ExportAgendaNode[],
  t: Translate,
  depth = 0,
): Content[] {
  const content: Content[] = [];
  const indent = depth * 16;
  for (const node of nodes) {
    content.push({
      text: [
        ...(node.numbering !== null
          ? [{ text: `${node.numbering}. `, bold: true, color: CREUP_RED }]
          : []),
        node.titleHidden ? t("agendaHiddenTitle") : node.title,
      ],
      style: "agendaItem",
      bold: depth === 0,
      margin: [indent, depth === 0 ? 7 : 3, 0, 1],
    });
    if (node.description) {
      content.push({
        text: node.description,
        style: "agendaDescription",
        margin: [indent + 16, 0, 0, 1],
      });
    }
    if (node.documents.length > 0) {
      content.push({
        ul: node.documents.map((doc) => ({
          text: [
            doc.title,
            {
              text: `  ${[t(`documentKinds.${doc.kind}`), doc.reference].filter(Boolean).join(" · ")}`,
              color: MUTED_GREY,
            },
          ],
        })),
        style: "agendaDocument",
        type: "circle",
        margin: [indent + 16, 1, 0, 2],
      });
    }
    content.push(...agendaContent(node.children, t, depth + 1));
  }
  return content;
}

/** Assembly dossier: cover, agenda and every published document (clean). */
export function buildAssemblyPdf(
  data: AssemblyExportData,
  locale: ExportLocale,
  brand?: ExportBrand,
  options: PdfLayoutOptions = {},
): TDocumentDefinitions {
  const t = createTranslator(locale);
  const { assembly } = data;
  const typeName = t(`assemblyTypes.${assembly.type}`);
  const label = formatAssemblyOrdinal(assembly, locale);

  const content: Content[] = [
    { text: label, style: "coverLabel" },
    { text: typeName, style: "coverType" },
    {
      text: formatExportDateRange(
        assembly.startDate,
        assembly.endDate,
        locale,
        t,
      ),
      style: "coverMeta",
    },
    { text: assembly.location, style: "coverMeta" },
    {
      text: t("footer.generatedAt", {
        date: formatExportDateTime(data.generatedAt, locale),
      }),
      style: "coverMeta",
      color: MUTED_GREY,
    },
    {
      text: t("agendaTitle"),
      style: "sectionTitle",
      pageBreak: "before",
      outline: true,
      outlineText: t("agendaTitle"),
    },
    ...(data.agenda.length > 0
      ? agendaContent(data.agenda, t)
      : [{ text: t("agendaEmpty"), style: "note" }]),
  ];

  if (data.documents.length === 0) {
    content.push({
      text: t("noPublishedDocuments"),
      style: "note",
      margin: [0, 14, 0, 0],
    });
  }

  data.documents.forEach((entry, index) => {
    const outlineId = `export-document-${index}`;
    const links = new LinkRegistry();
    const text =
      entry.meta.format === "file"
        ? null
        : withApprovalLine(entry.blocks, entry.meta, assembly);
    content.push(
      ...documentHeading({
        meta: entry.meta,
        assembly,
        locale,
        t,
        outlineId,
        pageBreak: true,
        vote: !text?.filled,
      }),
    );
    if (entry.meta.format === "file") {
      content.push({
        text: entry.meta.fileName
          ? t("fileDocument", { file: entry.meta.fileName })
          : t("fileDocumentUnnamed"),
        style: "note",
      });
      return;
    }
    content.push(
      ...cleanBody(
        text?.blocks ?? entry.blocks,
        {
          links,
          outline: { parentId: outlineId },
          images: data.images,
          justify: options.justified !== false,
        },
        t,
        entry.source === "consolidated"
          ? pendingConciliationNotes(entry.meta, locale, t)
          : undefined,
      ),
      ...linksSection(links, t),
    );
  });

  return withContentImages(
    pdfFrame({
      locale,
      t,
      assembly,
      title: `${label} · ${typeName}`,
      content,
      brand,
      bandLabel: t("band.internalDocument"),
    }),
    data.images,
  );
}

/** Adds the text's images to the PDF's (the letterhead's logos stay). */
export function withContentImages(
  definition: TDocumentDefinitions,
  images: Record<string, ExportImage> | undefined,
): TDocumentDefinitions {
  const entries = pdfImages(images);
  if (Object.keys(entries).length > 0) {
    definition.images = { ...definition.images, ...entries };
  }
  return definition;
}
