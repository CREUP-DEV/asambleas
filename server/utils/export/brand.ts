/**
 * CREUP's letterhead for PDF exports, after the template of its documents
 * (Google Docs, A4): the CREUP logo top left, the ESU logo top right, a
 * burgundy band down the left edge labelled "Documentación interna", and the
 * website and email centred in the footer with the page count on the right.
 * Positions and sizes are the template's, in points.
 */

import type { Font } from "fontkit";
import type { DocumentKind } from "../../../shared/constants/domain";
import {
  CELL_FILLS,
  cellFillOf,
  cellFillTextColour,
  type CellFillName,
} from "../../../shared/constants/cellFills";
import type { BrandOutlineGeometry } from "./brandOutline";

/** Files bundled in server/assets, read by the export worker. */
export const BRAND_FILES = {
  creupLogo: "brand/creup-logo.png",
  esuLogo: "brand/esu-logo.png",
} as const;

export interface ExportBrand {
  /**
   * The CREUP and ESU logos, PNGs taken from the template. pdfmake embeds an
   * image once for every page; an SVG logo it would draw again on each,
   * about 85 KB a page for CREUP's.
   */
  creupLogoPng: Buffer;
  esuLogoPng: Buffer;
  /**
   * Raleway Bold, opened with fontkit, to draw the band's label and the
   * watermark here. The export worker's brand (loadBrand) has none: the app
   * never loads fontkit, and the render process draws them
   * (brandOutline.ts). The tests' has it, to render in their own process.
   */
  labelFont?: Font;
}

/**
 * The template's colours, each named once (ARQ-35): the PDF (content.ts,
 * pdfBuilder.ts, packagePdf.ts), the Word file (docxWriter.ts, which drops
 * the `#`) and the email (notifications/template.ts) read them from here.
 * BRAND_RED and QUOTE_GREY are the app's `--color-creup-red-900` and
 * `--color-creup-dark-gray-900` (main.css); content.test.ts keeps them equal.
 */
export const BRAND_RED = "#792225";
/** Body text that is not black: meta lines, legends, list entries. */
export const TEXT_GREY = "#333333";
/** A quotation's text. */
export const QUOTE_GREY = "#3d3d3d";
/** Notes, withdrawn marks, struck text. */
export const MUTED_GREY = "#6b6b6b";
/** Links, in the blue of the template. */
export const LINK_BLUE = "#1155cc";

/**
 * One level of the template's type, in points: what the PDF's styles
 * (CONTENT_STYLES in content.ts) and the Word file's (buildDocumentDocx,
 * through `half` and `twips`) both read, so the two never drift (ARQ-35).
 * How each lays a level out beyond it (pdfmake's line height of a heading,
 * the bar's and the box's frames, Word's space before a heading) stays in
 * each.
 */
export interface TemplateType {
  size: number;
  bold?: true;
  italics?: true;
  color?: string;
  /** Space after the block. */
  after?: number;
  /** Line height, as a multiple of the size (Word's `line` is it × 240). */
  lineHeight?: number;
  /** Indent on both sides. */
  indent?: number;
}

/**
 * CREUP's document template: Raleway 11 pt at 1.15 lines and 12 pt after
 * every block, list items 5 pt apart, four heading levels and an annex's
 * heading in burgundy (level 1 white on the burgundy bar, level 3 in the
 * burgundy box, not bold), quotations in grey italics 18 pt in.
 */
export const TEMPLATE_TYPE = {
  body: { size: 11, lineHeight: 1.15, after: 12 },
  listItem: { size: 11, after: 5 },
  heading1: { size: 15, bold: true, color: "#ffffff", after: 12 },
  heading2: { size: 14, bold: true, color: BRAND_RED, after: 12 },
  heading3: { size: 12, color: BRAND_RED, after: 12 },
  heading4: { size: 12, bold: true, color: BRAND_RED, after: 12 },
  annex: { size: 14, bold: true, color: BRAND_RED, after: 12 },
  quote: { size: 11, italics: true, color: QUOTE_GREY, indent: 18 },
  /**
   * A note in the text: what a change of format does, in the annotated PDF,
   * and, bold in burgundy, the one that opens a passage pending
   * conciliation, in the PDF and the Word file alike.
   */
  note: { size: 8, italics: true },
} as const satisfies Record<string, TemplateType>;

/**
 * How a table cell looks in the template, whatever draws it (the PDF's
 * cells in content.ts, the Word file's in docxWriter.ts): a fill of the
 * palette with the text colour that reads on it, or, on a header without
 * one, the template's burgundy with white text; a header's text is bold.
 * Colours as `#rrggbb`.
 */
export function templateCellLook(cell: {
  fill?: CellFillName;
  shade?: boolean;
  header?: boolean;
}): { fill?: string; text?: string; bold: boolean } {
  const fill = cellFillOf(cell);
  const bold = cell.header === true;
  if (fill) {
    return { fill: CELL_FILLS[fill].hex, text: cellFillTextColour(fill), bold };
  }
  return cell.header ? { fill: BRAND_RED, text: "#ffffff", bold } : { bold };
}

/** A4 in points, as pdfmake lays it out. */
export const PAGE_WIDTH = 595.28;
export const PAGE_HEIGHT = 841.89;

/** The template's margins: left, top, right, bottom. */
export const TEMPLATE_MARGINS: [number, number, number, number] = [
  85, 92.1, 85.6, 69.7,
];

/** The text column: the page between the template's left and right margins. */
export const CONTENT_WIDTH =
  PAGE_WIDTH - TEMPLATE_MARGINS[0] - TEMPLATE_MARGINS[2];

/**
 * The CREUP logo is cropped to its drawing (rendered from public/marca at
 * 1800 px), so it sits where the drawing does in the template's padded one.
 */
export const LOGOS = {
  creup: { x: 69.4, y: 36.7, width: 129 },
  esu: { x: 452.5, y: 37, width: 92.3 },
} as const;

/** The positioning cover: logo, rule and contact band, from the top. */
export const COVER = {
  logo: { y: 576, width: 292 },
  rule: { y: 689, width: 2.7 },
  band: { y: 733, height: 27 },
} as const;

/** Label keys (`export.pdf.band.*`) for the band, by document kind. */
const BAND_LABELS: Partial<Record<DocumentKind, string>> = {
  internal_motion: "internalMotion",
  regulation: "ownRegulations",
  statutes: "ownRegulations",
  positioning: "positioning",
  resolution: "resolution",
  // Accounts and budgets (user's decisions of 2026-11-26).
  accounts: "accounting",
  budget: "accounting",
};

/**
 * Whether the band names the association itself, in full, as the acta de
 * acuerdos' does: an executive report (user's decisions of 2026-11-26).
 */
export function bandNamesAssociation(kind: DocumentKind): boolean {
  return kind === "executive_report";
}

/**
 * The kinds whose PDF opens with an index of their headings, with their
 * pages (user's decisions of 2026-11-26), as CREUP's templates do:
 * regulations, internal motions, executive reports, accounts and budgets,
 * positionings. A resolution is read straight after its approval line.
 */
const INDEXED_KINDS: readonly DocumentKind[] = [
  "regulation",
  "statutes",
  "internal_motion",
  "executive_report",
  "accounts",
  "budget",
  "positioning",
];

export function hasIndex(kind: DocumentKind): boolean {
  return INDEXED_KINDS.includes(kind);
}

/** What the band says: the kind of document, or "internal document". */
export function bandLabelKey(kind: DocumentKind): string {
  return BAND_LABELS[kind] ?? "internalDocument";
}

/** Positionings open with a cover page. */
export function hasCover(kind: DocumentKind): boolean {
  return kind === "positioning";
}

/** The band: its left edge, top and width; it runs off the bottom. */
const BAND = { x: 26.8, y: 373.4, width: 30 } as const;

export const CONTACT = {
  web: { text: "www.creup.es", href: "https://www.creup.es/" },
  email: { text: "info@creup.es", href: "mailto:info@creup.es" },
} as const;

/**
 * Where the band and the watermark go, for brandOutlineNode (brandOutline.ts),
 * which draws them here or in the render process.
 */
export const BRAND_OUTLINE_GEOMETRY: BrandOutlineGeometry = {
  pageWidth: PAGE_WIDTH,
  pageHeight: PAGE_HEIGHT,
  band: BAND,
  bandLabelBottom: 40,
  red: BRAND_RED,
};
