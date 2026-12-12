/**
 * CREUP's letterhead for PDF exports, after the template of its documents
 * (Google Docs, A4): the CREUP logo top left, the ESU logo top right, a
 * burgundy band down the left edge labelled "Documentación interna", and the
 * website and email centred in the footer with the page count on the right.
 * Positions and sizes are the template's, in points.
 */

import type { Font } from "fontkit";
import type { DocumentKind } from "../../../shared/constants/domain";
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
