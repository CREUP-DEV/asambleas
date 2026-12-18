import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TabStopType,
  TextRun,
  WidthType,
  type IParagraphOptions,
  type ParagraphChild,
} from "docx";
import { CELL_FILLS } from "../../../shared/constants/cellFills";
import type { Block, Mark } from "../../../shared/types/content";
import {
  clampHeadingLevel,
  clampListLevel,
} from "../../../shared/types/content";
import {
  formatListNumber,
  markerOf,
  orderedListNumbers,
} from "../../../shared/utils/content/lists";
import { inlineRuns, runHref } from "../../../shared/utils/content/inline";
import {
  formulaRuns,
  loadFormulaEngine,
} from "../../../shared/utils/content/formula";
import { formulaToDocx } from "./formulaDocx";
import {
  gridSides,
  groupTables,
  tableGrid,
  tableLayoutOf,
  type CellSideLook,
} from "../../../shared/utils/content/tables";
import {
  BRAND_RED,
  CONTACT,
  CONTENT_WIDTH,
  LINK_BLUE,
  LOGOS,
  TEMPLATE_MARGINS,
  TEMPLATE_TYPE as TYPE,
  templateCellLook,
  type ExportBrand,
  type TemplateType,
} from "./brand";
import type { ExportImage } from "./content";
import { DEFAULT_LOCALE } from "../../../shared/constants/locales";
import { toIntlLocale } from "../../../shared/utils/dates";

/**
 * The editable version of a document's text, as a Word file: the same
 * blocks the PDF lays out (structured content, never HTML), on CREUP's
 * template as far as Word goes (the logos in the header, the website and
 * the page count in the footer, Raleway, burgundy headings). Lists carry
 * their numbers as text, the ones the PDF shows, so they never renumber in
 * a word processor; bullets are real lists. Links keep only safe addresses
 * (runHref: a run's first safe one, trimmed), as everywhere.
 */

export interface DocxDocumentData {
  title: string;
  /** "80.ª AGO", the file's subject. */
  assemblyLabel: string;
  /** The footer's page count, "{page} de {total}" (export.pdf.footer.page). */
  pageCount: string;
  /**
   * The lines the PDF prints under the title, already worded
   * (documentLeadLines): how the text was approved when its template's
   * approval line does not say it, and the passages pending conciliation
   * (`strong`, in bold burgundy as in the PDF).
   */
  lead?: { text: string; strong?: true }[];
  blocks: Block[];
  /**
   * A note to open a block with, by block id: «Pendiente de conciliar E3 y
   * E5» before a passage approved pending conciliation
   * (pendingConciliationNotes), written as the PDF prints it (NOTE_LOOK).
   */
  notes?: ReadonlyMap<string, string>;
  /** The images the text shows, by asset id. */
  images?: Record<string, ExportImage>;
}

/** A colour as Word writes it: hex without the `#`, in capitals. */
const wordColour = (hex: string) => hex.slice(1).toUpperCase();
const RED = wordColour(BRAND_RED);
const LINK = wordColour(LINK_BLUE);
/** Points to twentieths of a point. */
const twips = (points: number) => Math.round(points * 20);
/** Points to pixels at 96 dpi, the unit of docx's image sizes. */
const pixels = (points: number) => Math.round((points * 96) / 72);
/** Font sizes go in half points. */
const half = (points: number) => Math.round(points * 2);
/** A line height (a multiple of the size) as Word's `line`, in 240ths. */
const lineOf = (lineHeight: number) => Math.round(lineHeight * 240);

const CONTENT_WIDTH_PT = CONTENT_WIDTH;
/**
 * Lists as CREUP's Word documents write them, and the PDF (user's reports
 * of 2026-11-26): each item's marker and first line stand in, 18 pt more
 * for each level, its next lines go back to the margin, and it leaves 5 pt
 * after it.
 */
const LIST_INDENT = 360;
const LIST_ITEM_SPACING = { after: twips(TYPE.listItem.after) };
const firstLineOf = (level: number) => LIST_INDENT * (level + 1);

const BULLETS = ["•", "◦", "▪"];

/** A PNG's size in pixels, from its header. */
function pngSize(png: Buffer): { width: number; height: number } {
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

function imageType(dataUrl: string): "png" | "jpg" | null {
  if (dataUrl.startsWith("data:image/png;")) return "png";
  if (dataUrl.startsWith("data:image/jpeg;")) return "jpg";
  return null;
}

function imageData(dataUrl: string): Buffer {
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
}

// Inline text -------------------------------------------------------------

interface RunStyle {
  bold?: boolean;
  italics?: boolean;
  color?: string;
}

/**
 * A formula as Word text (formulaRuns): italic, subscripts and
 * superscripts raised and lowered, fractions "a/b". For a source Word's
 * equations cannot take (formulaToDocx), so it still reads.
 */
function formulaTextRuns(source: string, style: RunStyle = {}): TextRun[] {
  return formulaRuns(source).map(
    (run) =>
      new TextRun({
        text: run.text,
        italics: true,
        bold: style.bold,
        color: style.color,
        subScript: run.script === "sub" || undefined,
        superScript: run.script === "sup" || undefined,
      }),
  );
}

/**
 * The text split where marks start and end, each run with its marks: the
 * runs of inlineRuns, as the screen's and the PDF's (ARQ-14).
 */
function markedRuns(
  text: string,
  marks: readonly Mark[],
  style: RunStyle = {},
): ParagraphChild[] {
  const children: ParagraphChild[] = [];
  for (const run of inlineRuns(text, marks)) {
    if (run.formula) {
      // A formula is one piece (the schema keeps other marks out of it).
      const equation = formulaToDocx(run.text, false);
      if (equation) children.push(equation);
      else children.push(...formulaTextRuns(run.text, style));
      continue;
    }
    const link = runHref(run);
    const runs = textRuns(run.text, {
      bold: style.bold || run.bold || undefined,
      italics: style.italics || run.italic || undefined,
      underline: run.underline || link ? {} : undefined,
      strike: run.strike || undefined,
      color: link ? LINK : style.color,
    });
    if (link) children.push(new ExternalHyperlink({ link, children: runs }));
    else children.push(...runs);
  }
  return children;
}

/** A run per line: a line break inside a block is a break in Word. */
function textRuns(
  text: string,
  options: Omit<ConstructorParameters<typeof TextRun>[0] & object, "text">,
): TextRun[] {
  return text.split("\n").map(
    (line, index) =>
      new TextRun({
        ...options,
        text: line,
        break: index > 0 ? 1 : undefined,
      }),
  );
}

/**
 * The note that opens a block («[Pendiente de conciliar E3 y E5] »), in
 * the PDF's look (blocksToPdf): the notes' small italics, bold, in
 * burgundy (TEMPLATE_TYPE.note).
 */
function noteRuns(note: string | undefined): TextRun[] {
  if (!note) return [];
  return [
    new TextRun({
      text: `[${note}] `,
      size: half(TYPE.note.size),
      italics: TYPE.note.italics,
      bold: true,
      color: RED,
    }),
  ];
}

// Blocks ------------------------------------------------------------------

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
] as const;

function alignment(block: Block): IParagraphOptions["alignment"] {
  if (block.align === "center") return AlignmentType.CENTER;
  if (block.align === "right") return AlignmentType.RIGHT;
  return undefined;
}

function imageParagraph(
  block: Block,
  images: Record<string, ExportImage> | undefined,
): Paragraph {
  const image = block.image ? images?.[block.image.asset] : undefined;
  const type = image ? imageType(image.dataUrl) : null;
  if (!image || !type || !block.image) {
    // Like the PDF: what the image shows, when the file is missing.
    return new Paragraph({
      alignment: alignment(block),
      children: [new TextRun({ text: block.image?.alt ?? "", italics: true })],
    });
  }
  const maxWidth = pixels(CONTENT_WIDTH_PT);
  const scale = Math.min(1, maxWidth / Math.max(1, image.width));
  return new Paragraph({
    alignment: alignment(block) ?? AlignmentType.CENTER,
    children: [
      new ImageRun({
        type,
        data: imageData(image.dataUrl),
        transformation: {
          width: Math.round(image.width * scale),
          height: Math.round(image.height * scale),
        },
        altText: {
          name: block.image.alt.slice(0, 120) || "image",
          description: block.image.alt,
          title: block.image.alt.slice(0, 120),
        },
      }),
    ],
  });
}

/**
 * The style an annex's heading takes (Block.annex): centred in burgundy and
 * bold as the PDF's, a heading of the outline's first level for Word, and
 * the style the import reads back as an annex (docx.ts, STYLE_MAP).
 */
const ANNEX_STYLE = { id: "CREUPAnexo", name: "CREUP Anexo" } as const;

/**
 * The style of the lines under the title (DocxDocumentData.lead): the
 * platform prints them from the final vote, so the import leaves them out
 * (docx.ts, STYLE_MAP) and a text prepared from this file carries no stale
 * approval.
 */
const LEAD_STYLE = { id: "CREUPAprobacion", name: "CREUP Aprobación" } as const;

function blockParagraph(
  block: Block,
  numbers: Map<string, number>,
  images: Record<string, ExportImage> | undefined,
  style: RunStyle = {},
  /** The text's first block, which never opens with an empty page. */
  first = false,
  /** A note that opens the block's text (DocxDocumentData.notes). */
  note?: string,
): Paragraph {
  if (block.type === "image") return imageParagraph(block, images);
  if (block.type === "formula") {
    // A native Word equation, centred; text when Word cannot take it.
    const equation = formulaToDocx(block.text, true);
    return new Paragraph({
      alignment: AlignmentType.CENTER,
      children: equation ? [equation] : formulaTextRuns(block.text, style),
    });
  }
  const align = alignment(block);
  const text = () => [
    ...noteRuns(note),
    ...markedRuns(block.text, block.marks, style),
  ];
  // «Empezar en una página nueva», never inside a table, as the paragraph's
  // own setting: Word lays it out as the PDF does, and the import reads it
  // back (docx.ts, insertPageBreaksBefore).
  const newPage =
    (block.pageBreak || block.annex) && !block.cell && !first
      ? { pageBreakBefore: true }
      : {};
  // An annex's heading, in its own style (ANNEX_STYLE).
  if (block.type === "heading" && block.annex && !block.cell) {
    return new Paragraph({
      style: ANNEX_STYLE.id,
      ...newPage,
      children: text(),
    });
  }
  if (block.type === "heading") {
    const level = clampHeadingLevel(block.level);
    return new Paragraph({
      heading: HEADINGS[level - 1],
      alignment: align,
      ...newPage,
      children: text(),
    });
  }
  if (block.type === "quote") {
    return new Paragraph({
      style: "Quote",
      alignment: align,
      children: text(),
    });
  }
  if (block.type === "list_item") {
    const level = clampListLevel(block.level);
    if (block.list === "ordered") {
      const n = numbers.get(block.id) ?? 1;
      return new Paragraph({
        alignment: align,
        spacing: LIST_ITEM_SPACING,
        indent: { firstLine: firstLineOf(level) },
        children: [
          new TextRun({
            ...style,
            text: `${formatListNumber(n, markerOf(block))} `,
          }),
          ...text(),
        ],
      });
    }
    return new Paragraph({
      alignment: align,
      spacing: LIST_ITEM_SPACING,
      numbering: { reference: "bullets", level },
      children: text(),
    });
  }
  return new Paragraph({
    alignment: align,
    ...newPage,
    children: text(),
  });
}

const TABLE_BORDER = { style: BorderStyle.SINGLE, size: 6, color: RED };

/**
 * A cell's side as Word draws it: hidden, the thin rule or a thick one, in
 * its colour from the palette or the template's.
 */
function sideBorder({ edge, colour }: CellSideLook) {
  if (edge === "none") {
    return { style: BorderStyle.NONE, size: 0, color: "auto" };
  }
  return {
    ...TABLE_BORDER,
    size: edge === "thick" ? 12 : TABLE_BORDER.size,
    color: colour ? wordColour(CELL_FILLS[colour].hex) : RED,
  };
}

/** Body of the document: plain blocks, and tables as Word tables. */
function bodyOf(
  blocks: Block[],
  images: Record<string, ExportImage> | undefined,
  notes: ReadonlyMap<string, string> | undefined,
): (Paragraph | Table)[] {
  const numbers = orderedListNumbers(blocks);
  const children: (Paragraph | Table)[] = [];
  for (const run of groupTables(blocks)) {
    if (run.kind === "blocks") {
      for (const block of run.items) {
        children.push(
          blockParagraph(
            block,
            numbers,
            images,
            {},
            children.length === 0,
            notes?.get(block.id),
          ),
        );
      }
      continue;
    }
    const grid = tableGrid(run.table, (block) => block.text.trim() === "");
    // A narrower table keeps its width and place; a table with sides of
    // its own gives each cell all four, as the PDF draws them.
    const place = tableLayoutOf(run.table);
    const edges = grid.rows.some((row) =>
      row.some((cell) => cell.cell.borders || cell.cell.borderColor),
    )
      ? gridSides(grid)
      : null;
    // Word joins tables with nothing between them into one: an empty
    // paragraph keeps consecutive tables apart.
    if (children[children.length - 1] instanceof Table) {
      children.push(new Paragraph({}));
    }
    children.push(
      new Table({
        width: { size: place.width, type: WidthType.PERCENTAGE },
        alignment:
          place.align === "center"
            ? AlignmentType.CENTER
            : place.align === "right"
              ? AlignmentType.RIGHT
              : undefined,
        borders: {
          top: TABLE_BORDER,
          bottom: TABLE_BORDER,
          left: TABLE_BORDER,
          right: TABLE_BORDER,
          insideHorizontal: TABLE_BORDER,
          insideVertical: TABLE_BORDER,
        },
        rows: grid.rows.map(
          (row, rowIndex) =>
            new TableRow({
              tableHeader: rowIndex < grid.headerRows || undefined,
              children: row.map((cell) => {
                // As the PDF's cells (templateCellLook).
                const look = templateCellLook(cell.cell);
                const color = look.text ? wordColour(look.text) : undefined;
                const sides = edges?.get(cell);
                return new TableCell({
                  borders: sides
                    ? {
                        top: sideBorder(sides.top),
                        right: sideBorder(sides.right),
                        bottom: sideBorder(sides.bottom),
                        left: sideBorder(sides.left),
                      }
                    : undefined,
                  columnSpan: cell.colspan > 1 ? cell.colspan : undefined,
                  rowSpan: cell.rowspan > 1 ? cell.rowspan : undefined,
                  shading: look.fill
                    ? {
                        type: ShadingType.CLEAR,
                        fill: wordColour(look.fill),
                        color: "auto",
                      }
                    : undefined,
                  children: cell.blocks.map((block) =>
                    blockParagraph(
                      block,
                      numbers,
                      images,
                      { bold: look.bold || undefined, color },
                      false,
                      notes?.get(block.id),
                    ),
                  ),
                });
              }),
            }),
        ),
      }),
    );
  }
  return children;
}

// Document ------------------------------------------------------------------

function headerOf(brand: ExportBrand | undefined): Header {
  if (!brand) {
    return new Header({
      children: [
        new Paragraph({
          children: [
            new TextRun({
              text: "CREUP",
              bold: true,
              color: RED,
              size: half(22),
            }),
          ],
        }),
      ],
    });
  }
  const logo = (png: Buffer, widthPt: number) => {
    const size = pngSize(png);
    const width = pixels(widthPt);
    return new ImageRun({
      type: "png",
      data: png,
      transformation: {
        width,
        height: Math.round((size.height / size.width) * width),
      },
      altText: { name: "logo", description: "", title: "" },
    });
  };
  return new Header({
    children: [
      new Paragraph({
        tabStops: [
          { type: TabStopType.RIGHT, position: twips(CONTENT_WIDTH_PT) },
        ],
        children: [
          logo(brand.creupLogoPng, LOGOS.creup.width),
          new TextRun({ text: "\t" }),
          logo(brand.esuLogoPng, LOGOS.esu.width),
        ],
      }),
    ],
  });
}

function footerOf(pageCount: string): Footer {
  const red = { color: RED };
  const count = pageCount
    .split(/(\{page\}|\{total\})/)
    .filter(Boolean)
    .map((part) =>
      part === "{page}"
        ? new TextRun({ bold: true, children: [PageNumber.CURRENT] })
        : part === "{total}"
          ? new TextRun({ bold: true, children: [PageNumber.TOTAL_PAGES] })
          : new TextRun({ ...red, text: part }),
    );
  return new Footer({
    children: [
      new Paragraph({
        tabStops: [
          { type: TabStopType.CENTER, position: twips(CONTENT_WIDTH_PT / 2) },
          { type: TabStopType.RIGHT, position: twips(CONTENT_WIDTH_PT) },
        ],
        children: [
          new TextRun({ text: "\t" }),
          new ExternalHyperlink({
            link: CONTACT.web.href,
            children: [
              new TextRun({ ...red, text: CONTACT.web.text, underline: {} }),
            ],
          }),
          new TextRun({ ...red, text: " – " }),
          new ExternalHyperlink({
            link: CONTACT.email.href,
            children: [
              new TextRun({ ...red, text: CONTACT.email.text, underline: {} }),
            ],
          }),
          new TextRun({ text: "\t" }),
          ...count,
        ],
      }),
    ],
  });
}

/** A heading level's type (TEMPLATE_TYPE) as Word's run style. */
function headingRun(type: TemplateType) {
  return {
    font: "Raleway",
    size: half(type.size),
    ...(type.bold ? { bold: true } : {}),
    ...(type.color ? { color: wordColour(type.color) } : {}),
  };
}

/** The document's text as a .docx file. */
export async function buildDocumentDocx(
  data: DocxDocumentData,
  brand?: ExportBrand,
): Promise<Buffer> {
  // The formulas are drawn as the screen draws them (temmlMarkup).
  await loadFormulaEngine();
  const document = new Document({
    creator: "CREUP",
    title: data.title,
    subject: data.assemblyLabel,
    styles: {
      default: {
        document: {
          // The text is the document's own, always in Spanish whatever the
          // export's language (documents are never translated): Word's
          // proofing and screen readers read it as Spanish.
          run: {
            font: "Raleway",
            size: half(TYPE.body.size),
            language: { value: toIntlLocale(DEFAULT_LOCALE) },
          },
          paragraph: {
            spacing: {
              after: twips(TYPE.body.after),
              line: lineOf(TYPE.body.lineHeight),
            },
          },
        },
        heading1: {
          run: headingRun(TYPE.heading1),
          paragraph: {
            shading: { type: ShadingType.CLEAR, fill: RED, color: "auto" },
            spacing: { before: twips(12), after: twips(TYPE.heading1.after) },
            keepNext: true,
          },
        },
        heading2: {
          run: headingRun(TYPE.heading2),
          paragraph: {
            spacing: { before: twips(6), after: twips(TYPE.heading2.after) },
            keepNext: true,
          },
        },
        heading3: {
          run: headingRun(TYPE.heading3),
          paragraph: {
            border: {
              top: TABLE_BORDER,
              bottom: TABLE_BORDER,
              left: TABLE_BORDER,
              right: TABLE_BORDER,
            },
            spacing: { after: twips(TYPE.heading3.after) },
            keepNext: true,
          },
        },
        heading4: {
          run: headingRun(TYPE.heading4),
          paragraph: {
            spacing: { after: twips(TYPE.heading4.after) },
            keepNext: true,
          },
        },
        title: {
          run: { font: "Raleway", size: half(22), bold: true, color: RED },
          paragraph: { spacing: { after: twips(16) } },
        },
      },
      paragraphStyles: [
        {
          id: "Quote",
          name: "Quote",
          basedOn: "Normal",
          next: "Normal",
          quickFormat: true,
          run: {
            italics: TYPE.quote.italics,
            color: wordColour(TYPE.quote.color),
          },
          paragraph: {
            indent: {
              left: twips(TYPE.quote.indent),
              right: twips(TYPE.quote.indent),
            },
          },
        },
        {
          ...LEAD_STYLE,
          basedOn: "Normal",
          next: "Normal",
        },
        {
          ...ANNEX_STYLE,
          basedOn: "Normal",
          next: "Normal",
          quickFormat: true,
          run: headingRun(TYPE.annex),
          paragraph: {
            alignment: AlignmentType.CENTER,
            spacing: { after: twips(TYPE.annex.after) },
            keepNext: true,
            outlineLevel: 0,
          },
        },
      ],
    },
    numbering: {
      config: [
        {
          reference: "bullets",
          levels: Array.from({ length: 9 }, (_, level) => ({
            level,
            format: LevelFormat.BULLET,
            text: BULLETS[level % BULLETS.length]!,
            alignment: AlignmentType.LEFT,
            style: {
              paragraph: {
                indent: {
                  left: 0,
                  firstLine: firstLineOf(level),
                },
              },
            },
          })),
        },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            margin: {
              left: twips(TEMPLATE_MARGINS[0]),
              top: twips(TEMPLATE_MARGINS[1]),
              right: twips(TEMPLATE_MARGINS[2]),
              bottom: twips(TEMPLATE_MARGINS[3]),
              header: twips(LOGOS.creup.y),
              footer: twips(28),
            },
          },
        },
        headers: { default: headerOf(brand) },
        footers: { default: footerOf(data.pageCount) },
        children: [
          new Paragraph({
            heading: HeadingLevel.TITLE,
            children: [new TextRun({ text: data.title })],
          }),
          ...(data.lead ?? []).map(
            (line, index, lines) =>
              new Paragraph({
                style: LEAD_STYLE.id,
                // The text starts after a paragraph's worth of space.
                spacing:
                  index === lines.length - 1 ? { after: twips(16) } : undefined,
                children: [
                  new TextRun({
                    text: line.text,
                    ...(line.strong ? { bold: true, color: RED } : {}),
                  }),
                ],
              }),
          ),
          ...bodyOf(data.blocks, data.images, data.notes),
        ],
      },
    ],
  });
  return Packer.toBuffer(document);
}
