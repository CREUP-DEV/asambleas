import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { setPriority } from "node:os";
import { inflateRawSync } from "node:zlib";
import { createError } from "h3";
import JSZip from "jszip";
// mammoth only runs in the converter process, which loads it by path (see
// runConverter). This import keeps it among the server's traced dependencies.
import "mammoth";
import { parseHTML } from "linkedom";
import { z } from "zod/v4";
import type { DocxImportDto } from "../../../shared/types/api";
import { htmlElementToBlocks } from "../../../shared/utils/content/editor";
import { blocksSchema } from "../../../shared/utils/schemas/content";
import {
  BLOCK_TEXT_MAX_LENGTH,
  DOCUMENT_MAX_BLOCKS,
} from "../../../shared/constants/content";
import { DOCX_EMPTY_REASON } from "../../../shared/constants/errorReasons";
import { pickEnv } from "../core/env";
import { httpError } from "../core/http";
import { logError, logWarn } from "../core/logger";
import { prepareImportedHtml } from "./docxHtml";

/**
 * DOCX import: Word file -> sanitized blocks. The file is never stored. Only
 * text, headings, lists, quotes and inline emphasis survive the conversion;
 * htmlElementToBlocks drops everything else and blocksSchema removes unsafe
 * links. Word numbers are written into the text (NUMBERING_SCRIPT), tables
 * stay tables, with their header cells, fills and spans (htmlElementToBlocks;
 * one nested in a cell becomes a paragraph per row), tables laid side by side
 * become tables one after the other, and footnotes, ordinal superscripts and
 * the Word title are adjusted (prepareImportedHtml). What is lost on the way
 * is reported as warnings: tracked changes, comments, images, the layout of
 * tables and highlighting.
 */

export { DOCX_MAX_BYTES } from "~~/shared/constants/uploads";

/**
 * Ceilings for one import. Two things make a small upload expensive:
 *
 * - The sizes in a ZIP are declared by whoever wrote it. Every entry is
 *   inflated here first (and discarded) against a budget of real bytes, after
 *   capping the entry count, so neither this process nor mammoth (which reads
 *   the same entries through the same JSZip) inflates more than the budget.
 * - mammoth parses each part it reads into a DOM with @xmldom/xmldom, whose
 *   lenient mode turns markup such as `<w:p a b c/>` or `<w:p a"x"b"y"/>` into
 *   one attribute node per name, and the relationships can make it parse the
 *   same part up to six times. Run in this process, a 150 KB upload took 3 GB
 *   and blocked the event loop for 22 s. No count over the raw bytes bounds
 *   that reliably, so mammoth runs in a separate Node process with its own
 *   heap ceiling and a wall-clock timeout: whatever the markup, it can neither
 *   exhaust this process's memory nor stall its event loop, and running out
 *   answers 413. A worker thread is not enough: when a worker reaches its
 *   resourceLimits, V8 can abort the whole process instead of the worker.
 *
 * The HTML mammoth returns is then parsed with linkedom and walked into blocks
 * here, synchronously: that is the part of an import that still runs on this
 * process's event loop, in three stretches (parsing, walking and validating)
 * with a turn of the loop between them. Before parsing, one pass over the
 * HTML (inspectHtml) bounds what they cost:
 *
 * - the nodes linkedom builds, a text node for every entity included;
 * - the nesting depth;
 * - the elements the walk visits, about 30 µs each with or without text;
 * - the marks that nested formatting multiplies;
 * - the text of each block, since one huge string costs several times more
 *   per byte than many small ones;
 * - the text and nodes the walk reads, counted as an earlier walk that read
 *   the cells of nested tables again for every row around them (the walk
 *   now reads each once);
 * - the nodes the walk copies to read list items, more the deeper they are.
 *
 * Before walking, prepareImportedHtml drops the repeated Word title, turns
 * footnotes into paragraphs and ordinal superscripts into "ª" and "º",
 * drops the underline of links and splits tables laid side by side, adding
 * no marks or nesting (the split moves cells already counted into new tables
 * and rows: one table more per part, one row more per row and part).
 *
 * The walk then stops at the first block past the document limit, and block
 * ids come from the system CSPRNG instead of cuid2, whose createId costs about
 * 0.35 ms each.
 *
 * Only one conversion runs at a time, so concurrent uploads cannot multiply
 * the converter's memory, and each user has at most one running or waiting,
 * so nobody can hold the queue. A conversion whose client went away leaves
 * the queue at once, and a running one is stopped.
 *
 * Measured: real CREUP resolutions and consolidated texts (0.4 to 0.8 MB, 200
 * to 600 blocks) convert in about 1 s, process start included, within 48 MB
 * of heap. A dense 3,000-paragraph document (the block limit) with ten
 * formatted runs each, 250,000 elements, takes 4.5 to 6 s in the converter
 * and converts with 224 MB of heap or more, not with 192, also carrying 28 MB
 * of pictures, as much as the uncompressed budget leaves it (Node 24 on
 * Windows, 2026-12-07; 3,000 plain paragraphs fit in 128). Saved by Word,
 * each paragraph and run carries its rsid attributes and full run
 * properties (font, size, colour, language), some 5.7 KB of XML a
 * paragraph: 1,000 such paragraphs (5.7 MB) convert with 256, 1,500 need
 * 384, 2,000 need 512 and 3,000 (17 MB) 1,024; a Word-saved table of 3,000
 * rows by 6 cells fails even with 1,024 (2026-12-08). The 150 KB upload
 * above answers 413 after about 7 s.
 *
 * The longest stretch this process's event loop is then blocked, measured on
 * a development machine with other work running:
 *
 * - 0.2 s for 3,000 plain paragraphs and 0.4 s for a 3,000-row table;
 * - 0.6 to 0.75 s for a 3,000-row table of six formatted cells, a table of
 *   19,000 tiny formatted cells or a one-column box of 45,000 blank
 *   paragraphs, each read once with their marks;
 * - 0.65 to 0.95 s for the largest documents the bounds admit, about 100,000
 *   nodes, such as 3,000 densely formatted paragraphs or list items;
 * - for uploads built against the bounds, each pushing one of them to the
 *   limit, 0.15 to 0.6 s with nested tables, table cells or 6 MB of text,
 *   and 0.85 to 1.35 s with 3,000 list items of 15 line breaks, the worst
 *   case found.
 *
 * Heavier load or a cold process can double these.
 *
 * Before the bounds, 4 to 12 KB files stalled it for 8 to 38 s: 30,000
 * paragraphs, text in ten nested tables, or a paragraph of entities.
 */
export interface DocxLimits {
  /** Entries in the central directory. A Word file holds a few dozen. */
  maxEntries: number;
  /** Pictures the converter hands back; the rest are left out. */
  maxImages: number;
  /** Bytes of one picture, as stored in the file; larger ones are left out. */
  maxImageBytes: number;
  /** Bytes of all the pictures together. */
  maxImagesBytes: number;
  /** Real uncompressed bytes of all entries together. */
  maxUncompressedBytes: number;
  /** V8 heap of the converter process, in MB. */
  converterHeapMb: number;
  /** Wall-clock time the converter process may take, in ms. */
  converterTimeoutMs: number;
  /** UTF-8 bytes of HTML the converter may return. */
  maxHtmlBytes: number;
  /**
   * Nodes linkedom builds from that HTML, at 2.5 to 5 µs each: elements, and
   * a text node for every entity (`&amp;`, `&lt;`, `&gt;`) and for every run
   * of text around them. An entity in an attribute value counts as one too.
   */
  maxHtmlNodes: number;
  /**
   * Elements nested inside each other in that HTML. Three nested tables
   * holding a five-level list in bold italic superscript links reach 27.
   */
  maxHtmlDepth: number;
  /**
   * Paragraphs, headings and list items outside tables, plus table rows: the
   * elements the walk visits. Each yields at most one block, but one without
   * text yields none and a footnote takes two (an item and its paragraph).
   * Paragraphs in table cells are read as lines of their row, or, in a table
   * of one column, walked like the text around it; the node count and
   * `maxBlocks` bound those.
   */
  maxBlockElements: number;
  /**
   * Marks the walk creates: one per bold, italic, underline, strikethrough or
   * link element around each text node, in tables or not. Nested links
   * multiply them: 30,000 line breaks inside 26 nested links made 870,000.
   */
  maxMarks: number;
  /**
   * Bytes of text that one block is built from: a paragraph, heading or list
   * item outside tables, or a row of an outermost table with every table
   * nested in it. A block holds at most BLOCK_TEXT_MAX_LENGTH characters;
   * entities and runs of spaces, which collapse, make the HTML longer.
   */
  maxBlockTextBytes: number;
  /**
   * Bytes of text the walk reads, plus NODE_READ_BYTES for each node it
   * visits: 30 to 50 ns a byte. The walk reads each node once, but this
   * still counts what an earlier walk read again in nested tables (see
   * readsAt), which took 38 s for 7 MB of text ten tables deep: stricter
   * than needed, never looser.
   */
  maxWalkReads: number;
  /**
   * Nodes the walk copies to read list items, at about 4 to 7 µs each with
   * the reading. It copies each item with everything nested in it, and each
   * nested list once more, so a node d lists deep is copied 2d - 1 times:
   * 90,000 line breaks five lists deep took 2 to 3.5 s.
   */
  maxListCopies: number;
  /** Blocks the walk may produce; it stops at the first one past this. */
  maxBlocks: number;
}

export const DOCX_LIMITS: DocxLimits = {
  maxEntries: 1_000,
  maxImages: 100,
  maxImageBytes: 10 * 1024 * 1024,
  // The archive's content is bounded to 32 MB already (maxUncompressedBytes).
  maxImagesBytes: 32 * 1024 * 1024,
  maxUncompressedBytes: 32 * 1024 * 1024,
  // The dense 3,000-paragraph document needs 224 (see above), and real
  // documents, Word-saved, fit with room: 256 stays with the app (126 to
  // 170 MB resident) inside the container's 640 MB
  // (docker-compose.production.example.yml), which 512 did not (INF-8). A
  // Word-saved document as densely formatted needs more (see above): past
  // 1,000 to 1,500 paragraphs it answers 413, with 512 past 2,000.
  converterHeapMb: 256,
  converterTimeoutMs: 15_000,
  maxHtmlBytes: 8 * 1024 * 1024,
  // 3,000 paragraphs, each with ten bold or italic words among plain text,
  // come to about 93,000; a 3,000-row table of six columns to 57,000.
  maxHtmlNodes: 100_000,
  maxHtmlDepth: 32,
  maxBlockElements: 2 * DOCUMENT_MAX_BLOCKS,
  // Ten runs, bold and italic, in each of 3,000 paragraphs.
  maxMarks: 20 * DOCUMENT_MAX_BLOCKS,
  // Five bytes per character, as if every one were an entity.
  maxBlockTextBytes: 5 * BLOCK_TEXT_MAX_LENGTH,
  // 3,000 densely formatted paragraphs come to 1 MB, 3,000 table rows of six
  // cells to 0.55 MB.
  maxWalkReads: 6 * 1024 * 1024,
  // A list of 3,000 densely formatted items, 93,000 nodes, copies each once.
  maxListCopies: 100_000,
  maxBlocks: DOCUMENT_MAX_BLOCKS,
};

/**
 * What visiting a node costs the walk in bytes of text read, with room to
 * spare: a read of a node in nested tables took 80 to 190 ns, of a byte of
 * text 30 to 50 ns.
 */
const NODE_READ_BYTES = 8;

/** Conversions running at once, and waiting for a slot, before a 429. */
const MAX_RUNNING_CONVERSIONS = 1;
const MAX_WAITING_CONVERSIONS = 6;

const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];
const CENTRAL_FILE_HEADER = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
const LESS_THAN = 0x3c;
const GREATER_THAN = 0x3e;
const SLASH = 0x2f;
const AMPERSAND = 0x26;
const NEWLINE = 0x0a;

/** Elements outside tables that htmlElementToBlocks turns into a block. */
const BLOCK_ELEMENTS = new Set([
  "p",
  "div",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);
/** Lists, whose items htmlElementToBlocks copies before reading them. */
const LIST_ELEMENTS = new Set(["ul", "ol"]);
/** Elements htmlElementToBlocks turns into a mark on the text inside them. */
const MARK_ELEMENTS = new Set([
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "strike",
  "a",
]);

/** Block ids shaped like the editor's cuid2 ids: a letter, then base 36. */
const BLOCK_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const BLOCK_ID_LENGTH = 24;

/** JSZip compression magics (lib/compressions.js and lib/flate.js). */
const STORE_MAGIC = "\x00\x00";
const DEFLATE_MAGIC = "\x08\x00";

const DOCUMENT_PART = "word/document.xml";
const COMMENTS_PART = "word/comments.xml";

type DocxWarning = DocxImportDto["warnings"][number];

/** JSZip's internal CompressedObject for an entry read from an archive. */
interface LoadedEntryData {
  compressedContent?: unknown;
  uncompressedSize?: unknown;
  compression?: { magic?: unknown } | null;
}

/**
 * What mammoth's defaults leave out. They already map Heading 1-6 to h1-h6,
 * which the walk turns into block levels 1-4 (5 and 6 become 4).
 *
 * - The Word title is not a heading: it usually repeats the document's own
 *   title, and as a heading it would share level 1 with Heading 1. It comes
 *   out as a bold `p.docx-title`, which prepareImportedHtml drops when it
 *   repeats the document's title and keeps as a paragraph otherwise. A
 *   subtitle is a paragraph.
 * - Quotes become quote blocks.
 * - Underline, which mammoth drops unless mapped.
 */
const STYLE_MAP = [
  "p[style-name='Title'] => p.docx-title:fresh > strong:fresh",
  "p[style-name='Subtitle'] => p:fresh",
  "p[style-name='Quote'] => blockquote > p:fresh",
  "p[style-name='Intense Quote'] => blockquote > p:fresh",
  // Spanish Word stores built-in style ids without the accent.
  "p.Ttulo => p.docx-title:fresh > strong:fresh",
  "p.Subttulo => p:fresh",
  "p.Ttulo1 => h1:fresh",
  "p.Ttulo2 => h2:fresh",
  "p.Ttulo3 => h3:fresh",
  "p.Ttulo4 => h4:fresh",
  "p.Ttulo5 => h5:fresh",
  "p.Ttulo6 => h6:fresh",
  "p.Cita => blockquote > p:fresh",
  "p.Citadestacada => blockquote > p:fresh",
  // An annex's heading as the platform's Word export writes it
  // (docxWriter.ts), for prepareImportedHtml (pageBreaks).
  "p[style-name='CREUP Anexo'] => h1.docx-annex:fresh",
  // The lines the Word export writes under the title from the final vote
  // (docxWriter.ts, `lead`): the platform prints them, they are not text.
  "p[style-name='CREUP Aprobación'] => !",
  "u => u",
  // The number of a list item, which prepareImportedHtml turns into the
  // list's marker and start (see NUMBERING_SCRIPT).
  "r[style-name='docx-list-label'] => span.docx-list-label",
  // A centred or right-aligned paragraph, for prepareImportedHtml.
  "r[style-name='docx-align'] => span.docx-align",
  // A page break in or before a paragraph, for prepareImportedHtml.
  "r[style-name='docx-page'] => span.docx-page",
  // A filled table cell, for prepareImportedHtml (see cellFills).
  "r[style-name='docx-cell'] => span.docx-cell",
  // An unfilled cell with no top or bottom rule, for prepareImportedHtml
  // (see cellFills and tableGaps).
  "r[style-name='docx-gap'] => span.docx-gap",
  // A cell's own borders, and a table's width, place and borders, for
  // prepareImportedHtml (see cellFills and tableBorders).
  "r[style-name='docx-borders'] => span.docx-borders",
  "r[style-name='docx-table'] => span.docx-table",
  // The entries of a table of contents Word wrote without a content
  // control: the platform builds its own from the headings.
  "p[style-name='toc 1'] => !",
  "p[style-name='toc 2'] => !",
  "p[style-name='toc 3'] => !",
  "p[style-name='toc 4'] => !",
  "p[style-name='toc 5'] => !",
  "p[style-name='toc 6'] => !",
  "p[style-name='toc 7'] => !",
  "p[style-name='toc 8'] => !",
  "p[style-name='toc 9'] => !",
];

// <w:ins>, <w:del>, <w:moveFrom>, <w:moveTo>, but not <w:instrText> or <w:delText>.
const TRACKED_CHANGE_PATTERN = /<w:(ins|del|moveFrom|moveTo)[\s>/]/;
const COMMENT_PATTERN = /<w:comment[\s>]/;
// Highlighted text, whose colour is lost: `w:val="none"` is no highlight.
const HIGHLIGHT_PATTERN = /<w:highlight\s+w:val="(?!none")/;
// The tags lostGraphic reads. No `<` inside one, so that a file of unclosed
// tags still takes linear time.
const GRAPHIC_TAG_PATTERN =
  /<(\/?)[\w.-]+:(AlternateContent|Choice|Fallback|graphicData|blip|imagedata)\b([^<>]*)>/g;
const GRAPHIC_URI_PATTERN = /\suri="[^"]*\/(?:chart|chartex|diagram)"/;

/**
 * Whether the text loses a chart (`chartex`: the newer kinds) or a SmartArt
 * (`diagram`). Word stores it as drawing data, not as a picture, so mammoth
 * skips it without a word. Of an `mc:AlternateContent` mammoth reads only the
 * `mc:Fallback`: a graphic in its `mc:Choice` is not lost when the fallback
 * holds a picture of it.
 */
export function losesGraphic(documentXml: string): boolean {
  interface Alternate {
    inChoice: boolean;
    /** A graphic in a choice, lost unless the fallback has a picture. */
    graphic: boolean;
    picture: boolean;
  }
  const open: Alternate[] = [];
  /** Tells what is outside about a graphic or a picture mammoth reaches. */
  const found = (kind: "graphic" | "picture"): boolean => {
    const outer = open.at(-1);
    if (!outer) return kind === "graphic";
    if (kind === "graphic") {
      if (!outer.inChoice) return true;
      outer.graphic = true;
    } else if (!outer.inChoice) {
      outer.picture = true;
    }
    return false;
  };
  for (const [, slash, name, rest] of documentXml.matchAll(
    GRAPHIC_TAG_PATTERN,
  )) {
    const closing = slash === "/";
    if (name === "AlternateContent") {
      if (rest!.endsWith("/")) continue;
      if (!closing) {
        open.push({ inChoice: false, graphic: false, picture: false });
        continue;
      }
      const done = open.pop();
      if (done?.graphic && !done.picture && found("graphic")) return true;
      if (done?.picture) found("picture");
    } else if (name === "Choice" || name === "Fallback") {
      const current = open.at(-1);
      if (current && !rest!.endsWith("/")) {
        current.inChoice = name === "Choice" && !closing;
      }
    } else if (!closing) {
      const isGraphic = name === "graphicData";
      if (isGraphic && !GRAPHIC_URI_PATTERN.test(rest!)) continue;
      if (found(isGraphic ? "graphic" : "picture")) return true;
    }
  }
  return open.some((alternate) => alternate.graphic && !alternate.picture);
}

/**
 * Word numbering, for the converter process (plain JavaScript, no backslashes
 * or backticks: it is spliced into a template literal).
 *
 * mammoth turns a numbered paragraph into a list item and never writes its
 * number, so "Artículo 5." would vanish from a heading and "c)" would become a
 * third item of a fresh "1, 2, 3" list. Here mammoth's numbering reader is
 * wrapped to also keep the format of each level, and a document transform
 * computes every label in document order.
 *
 * - A list item numbered the way blocks can number it ("1.", "a)", "IV.":
 *   its own level's number in one of the five formats, then "." or ")")
 *   stays a list item. Its marker and number travel as a hidden run
 *   (`docx-list-label`, "a)|3"), which prepareImportedHtml turns into the
 *   list's marker and, where the numbers do not simply follow on, a start.
 * - Any other numbered paragraph (a heading, "Artículo 5.", "1.1", legal
 *   numbering) gets its label written at its start and stops being a list
 *   item.
 * - Bulleted paragraphs stay lists.
 *
 * Counters follow Word:
 *
 * - they belong to the abstract numbering (w:abstractNum), so lists that
 *   share one continue each other's numbers;
 * - a w:num with w:lvlOverride/w:startOverride restarts its level the first
 *   time a paragraph of that w:num uses it;
 * - a level restarts when a higher one is used, unless w:lvlRestart says
 *   otherwise;
 * - an unused higher level referenced in w:lvlText counts as its start value.
 *
 * Checked against the numbers Word itself shows (Word.Paragraph ListString)
 * for drafts with several lists sharing an abstract numbering.
 */
/**
 * Word equations (Office Math), for the converter process (plain
 * JavaScript, no backslashes: it lives in a template string). mammoth drops
 * them, so before it reads document.xml every m:oMath or m:oMathPara is
 * replaced by a run whose text carries the equation as a small tree
 * (`n` element name, `v` m:val, `c` children, strings for text) in JSON,
 * base64, between FORMULA_OPEN and FORMULA_CLOSE. The parent reads it back
 * (formulasFromMarkers, omml.ts) as a formula block or mark. Depth and size
 * are bounded here, and again where it is read.
 */
const MATH_SCRIPT = `
const MATH_NAMESPACE = "{http://schemas.openxmlformats.org/officeDocument/2006/math}";
const FORMULA_OPEN = String.fromCharCode(0xe000);
const FORMULA_CLOSE = String.fromCharCode(0xe001);
function mathTree(node, depth, budget) {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return null;
  budget.count += 1;
  if (depth > 40 || budget.count > 4000) return null;
  const name = node.name.indexOf(MATH_NAMESPACE) === 0
    ? node.name.slice(MATH_NAMESPACE.length)
    : node.name.replace(/^.*:/, "");
  const out = { n: name.slice(0, 40) };
  const value = node.attributes && node.attributes[MATH_NAMESPACE + "val"];
  if (typeof value === "string") out.v = value.slice(0, 40);
  const kids = [];
  for (const child of node.children || []) {
    const converted = mathTree(child, depth + 1, budget);
    if (converted !== null && converted !== "") kids.push(converted);
  }
  if (kids.length) out.c = kids;
  return out;
}
function replaceMath(element, nodes) {
  if (!element || !element.children) return;
  element.children = element.children.map((child) => {
    if (
      child.type === "element" &&
      (child.name === MATH_NAMESPACE + "oMath" ||
        child.name === MATH_NAMESPACE + "oMathPara")
    ) {
      const tree = mathTree(child, 0, { count: 0 });
      if (!tree) return child;
      const payload = Buffer.from(JSON.stringify(tree), "utf8").toString("base64");
      return nodes.element("w:r", {}, [
        nodes.element("w:t", {}, [nodes.text(FORMULA_OPEN + payload + FORMULA_CLOSE)]),
      ]);
    }
    replaceMath(child, nodes);
    return child;
  });
}
function readMath(reader, nodes) {
  const read = reader.readXmlFromZipFile;
  reader.readXmlFromZipFile = function (file, part) {
    return read.call(this, file, part).then((document) => {
      // The body and its notes; the other parts hold no equations.
      if (document) replaceMath(document, nodes);
      return document;
    });
  };
}
`;

const NUMBERING_SCRIPT = `
const NUMBER_FORMATS = {
  decimal: (n) => String(n),
  decimalZero: (n) => (n >= 0 && n < 10 ? "0" + n : String(n)),
  lowerLetter: (n) => letters(n),
  upperLetter: (n) => letters(n).toUpperCase(),
  lowerRoman: (n) => roman(n).toLowerCase(),
  upperRoman: (n) => roman(n),
  ordinal: (n) => n + ".º",
  none: () => "",
};
// Word repeats the letter past z (aa, bb) and shows none for 0; past 30
// repeats, digits.
function letters(n) {
  if (n < 1) return "";
  if (n > 26 * 30) return String(n);
  return String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.ceil(n / 26));
}
const ROMAN = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"],
  [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"],
  [4, "IV"], [1, "I"]];
function roman(n) {
  if (n < 1 || n > 3999) return String(n);
  let out = "";
  for (const [value, digits] of ROMAN) {
    while (n >= value) {
      out += digits;
      n -= value;
    }
  }
  return out;
}
function formatNumber(n, numFmt) {
  return (NUMBER_FORMATS[numFmt] || NUMBER_FORMATS.decimal)(n);
}
function attribute(element, name) {
  return element.firstOrEmpty(name).attributes["w:val"];
}
function integer(value, fallback) {
  const n = Number(value);
  return value !== undefined && Number.isSafeInteger(n) ? n : fallback;
}
function readLevel(element) {
  const legal = element.first("w:isLgl");
  const legalValue = legal && legal.attributes["w:val"];
  return {
    numFmt: attribute(element, "w:numFmt") || "decimal",
    text: attribute(element, "w:lvlText"),
    // The schema's default is 0; Word always writes it.
    start: integer(attribute(element, "w:start"), 0),
    suffix: attribute(element, "w:suff") || "tab",
    legal: !!legal && legalValue !== "0" && legalValue !== "false",
    restart: integer(attribute(element, "w:lvlRestart"), undefined),
    styleId: attribute(element, "w:pStyle"),
  };
}
function readNumberingFormats(root, styles) {
  const abstracts = Object.create(null);
  root.getElementsByTagName("w:abstractNum").forEach((element) => {
    const levels = Object.create(null);
    element.getElementsByTagName("w:lvl").forEach((level) => {
      levels[integer(level.attributes["w:ilvl"], 0)] = readLevel(level);
    });
    abstracts[element.attributes["w:abstractNumId"]] = {
      levels,
      link: attribute(element, "w:numStyleLink"),
    };
  });
  const nums = Object.create(null);
  root.getElementsByTagName("w:num").forEach((element) => {
    const overrides = Object.create(null);
    element.getElementsByTagName("w:lvlOverride").forEach((override) => {
      const level = override.first("w:lvl");
      overrides[integer(override.attributes["w:ilvl"], 0)] = {
        start: integer(attribute(override, "w:startOverride"), undefined),
        level: level ? readLevel(level) : null,
      };
    });
    nums[element.attributes["w:numId"]] = {
      abstractId: attribute(element, "w:abstractNumId"),
      overrides,
    };
  });
  // Follows w:numStyleLink to the abstract numbering it names, as mammoth does.
  function resolve(abstractId, seen) {
    const abstract = abstracts[abstractId];
    if (!abstract) return null;
    if (!abstract.link) return abstractId;
    if (seen[abstractId]) return null;
    seen[abstractId] = true;
    const style = styles && styles.findNumberingStyleById(abstract.link);
    const num = style && nums[style.numId];
    return num ? resolve(num.abstractId, seen) : null;
  }
  return {
    forNum(numId, ilvl) {
      const num = nums[numId];
      const key = num ? resolve(num.abstractId, Object.create(null)) : null;
      if (key === null) return null;
      const levels = Object.assign(Object.create(null), abstracts[key].levels);
      for (const index of Object.keys(num.overrides)) {
        if (num.overrides[index].level) levels[index] = num.overrides[index].level;
      }
      return { key, numId, ilvl, levels, overrides: num.overrides };
    },
    forStyle(styleId) {
      let found = null;
      for (const key of Object.keys(abstracts)) {
        const levels = abstracts[key].levels;
        for (const index of Object.keys(levels)) {
          if (levels[index].styleId === styleId) {
            found = { key, numId: null, ilvl: Number(index), levels,
              overrides: Object.create(null) };
          }
        }
      }
      return found;
    },
  };
}
// Set when mammoth's numbering no longer has the shape wrapped here.
let numberingUnsupported = false;
function wrapNumberingReader(numberingXml) {
  const read = numberingXml && numberingXml.readNumberingXml;
  if (typeof read !== "function") throw new Error("numbering reader not found");
  numberingXml.readNumberingXml = function (root, readOptions) {
    const numbering = read(root, readOptions);
    if (!numbering || typeof numbering.findLevel !== "function" ||
        typeof numbering.findLevelByParagraphStyleId !== "function") {
      numberingUnsupported = true;
      throw new Error("unexpected numbering");
    }
    const formats = readNumberingFormats(root, readOptions && readOptions.styles);
    return {
      findLevel(numId, level) {
        const found = numbering.findLevel(numId, level);
        return found && Object.assign({}, found, {
          word: formats.forNum(numId, integer(level, 0)),
        });
      },
      findLevelByParagraphStyleId(styleId) {
        const found = numbering.findLevelByParagraphStyleId(styleId);
        return found && Object.assign({}, found, { word: formats.forStyle(styleId) });
      },
    };
  };
}
function numberLabels(documents) {
  const counters = new Map();
  const restarted = new Set();
  return (paragraph) => {
    const word = paragraph.numbering && paragraph.numbering.word;
    const level = word && word.levels[word.ilvl];
    if (!level || level.numFmt === "bullet") return paragraph;
    const ilvl = word.ilvl;
    let values = counters.get(word.key);
    if (!values) {
      values = [];
      counters.set(word.key, values);
    }
    const override = word.overrides[ilvl];
    const restartAt = override &&
      (override.start !== undefined ? override.start : override.level && override.level.start);
    const restartKey = word.numId + ":" + ilvl;
    if (word.numId !== null && restartAt !== undefined && !restarted.has(restartKey)) {
      restarted.add(restartKey);
      values[ilvl] = restartAt - 1;
    }
    if (values[ilvl] === undefined || values[ilvl] === null) values[ilvl] = level.start - 1;
    values[ilvl] += 1;
    for (let deeper = ilvl + 1; deeper < 9; deeper++) {
      const definition = word.levels[deeper];
      const restart = definition ? definition.restart : undefined;
      if (restart === 0) continue;
      if (restart === undefined || ilvl < restart) values[deeper] = null;
    }
    const marker = listMarker(paragraph, level, ilvl);
    if (marker) {
      const run = documents.Run([documents.Text(marker + "|" + values[ilvl])], {
        styleName: "docx-list-label",
      });
      return Object.assign({}, paragraph, {
        children: [run].concat(paragraph.children),
      });
    }
    const pattern = level.text === undefined ? "%" + (ilvl + 1) + "." : level.text;
    const label = pattern.replace(/%([1-9])/g, (match, digit) => {
      const index = Number(digit) - 1;
      const definition = word.levels[index];
      const value = values[index] !== undefined && values[index] !== null
        ? values[index] : definition ? definition.start : 1;
      return formatNumber(value,
        level.legal ? "decimal" : definition ? definition.numFmt : "decimal");
    });
    const children = label.trim()
      ? [documents.Run([documents.Text(label + (level.suffix === "nothing" ? "" : " "))])]
          .concat(paragraph.children)
      : paragraph.children;
    return Object.assign({}, paragraph, { numbering: null, children });
  };
}
// Numbering formats a list block can show (shared/types/content.ts).
const LIST_FORMATS = {
  decimal: "1",
  lowerLetter: "a",
  upperLetter: "A",
  lowerRoman: "i",
  upperRoman: "I",
};
// Paragraphs the style map makes headings: their number stays text.
function isHeading(paragraph) {
  const name = paragraph.styleName || "";
  const id = paragraph.styleId || "";
  return /^(heading|t[ií]tulo) ?[0-9]$/i.test(name) ||
    /^(title|t[ií]tulo)$/i.test(name) ||
    /^(Heading|Ttulo)[0-9]$/.test(id) || /^(Title|Ttulo)$/.test(id);
}
// The marker of a list item numbered as blocks can number it, else null.
function listMarker(paragraph, level, ilvl) {
  if (isHeading(paragraph) || level.legal) return null;
  const format = LIST_FORMATS[level.numFmt];
  const pattern = level.text === undefined ? "%" + (ilvl + 1) + "." : level.text;
  const match = /^%([1-9])([.)])$/.exec(pattern);
  if (!format || !match || Number(match[1]) !== ilvl + 1) return null;
  return format + match[2];
}
// mammoth makes a row a header whenever it has w:tblHeader, whatever its
// value; Google Docs writes w:val="0" on every row. Off values do not count.
function honourOffHeaders(nodes) {
  const first = nodes && nodes.Element && nodes.Element.prototype.first;
  if (typeof first !== "function") throw new Error("xml elements not found");
  nodes.Element.prototype.first = function (name) {
    const found = first.call(this, name);
    if (name !== "w:tblHeader" || !found) return found;
    const value = found.attributes && found.attributes["w:val"];
    return value === "0" || value === "false" || value === "off" ? undefined : found;
  };
}
// Centred and right-aligned paragraphs keep their alignment through a hidden
// run (docx-align), which prepareImportedHtml turns into data-align. Left and
// justified text are the default.
function alignmentRun(documents) {
  return (paragraph) => {
    const value = paragraph.alignment;
    const align = value === "center" ? "center"
      : value === "right" || value === "end" ? "right" : null;
    if (!align) return paragraph;
    const run = documents.Run([documents.Text(align)], { styleName: "docx-align" });
    return Object.assign({}, paragraph, { children: [run].concat(paragraph.children) });
  };
}
// A page break (w:br w:type="page"; never the lastRenderedPageBreak Word
// scatters, which mammoth skips) goes through a hidden run (docx-page):
// "before" when it comes ahead of the paragraph's text, "after" when it
// follows some. prepareImportedHtml (pageBreaks) puts it on the paragraph,
// or on the next one when it is empty or the break comes after its text.
// One pass over the paragraph's runs, and those of its links.
function pageBreakRun(documents) {
  return (paragraph) => {
    let seenText = false;
    let where = null;
    const visit = (children) => {
      for (const child of children || []) {
        if (child.type === "break" && child.breakType === "page") {
          where = seenText ? "after" : where || "before";
        } else if (child.type === "text") {
          if (child.value && child.value.trim()) seenText = true;
        } else if (child.children) visit(child.children);
      }
    };
    visit(paragraph.children);
    if (!where) return paragraph;
    const run = documents.Run([documents.Text(where)], { styleName: "docx-page" });
    return Object.assign({}, paragraph, { children: [run].concat(paragraph.children) });
  };
}
// A paragraph set to start on a new page (w:pageBreakBefore in its own
// properties, «Salto de página anterior»; the platform's Word export writes
// «Empezar en una página nueva» and annexes so), which mammoth does not
// read, gets a page break ahead of its text: pageBreakRun reads it as any
// other. Off values do not count.
function insertPageBreaksBefore(element, nodes) {
  if (!element || !element.children) return;
  for (const child of element.children) {
    if (child.type !== "element") continue;
    if (child.name === "w:p") {
      const properties = child.children.find((node) => node.name === "w:pPr");
      const flag = properties
        ? properties.children.find((node) => node.name === "w:pageBreakBefore")
        : null;
      const value = flag ? flag.attributes["w:val"] : null;
      if (flag && value !== "0" && value !== "false" && value !== "off") {
        child.children.splice(child.children.indexOf(properties) + 1, 0,
          nodes.element("w:r", {}, [nodes.element("w:br", { "w:type": "page" }, [])]));
      }
    }
    insertPageBreaksBefore(child, nodes);
  }
}
function readPageBreaksBefore(reader, nodes) {
  const read = reader.readXmlFromZipFile;
  reader.readXmlFromZipFile = function (file, part) {
    return read.call(this, file, part).then((document) => {
      if (document) insertPageBreaksBefore(document, nodes);
      return document;
    });
  };
}
// A table of contents (Word's and Google Docs', a content control in the
// "Table of Contents" gallery) is left out: its entries are the headings
// again, with page numbers that mean nothing on the platform, which shows
// its own index. A filled table cell starts with a hidden run (docx-cell)
// saying how, and in which colour ("dark:792225"): "dark" (a header row, a
// subtotal), which prepareImportedHtml turns into a header cell, since
// templates mark headers by colour and bold alone would make a header of
// every bold line of a statement; or "light". The colour becomes the nearest
// one of the platform's palette there. An unfilled cell whose top and bottom
// rules do not show starts with another hidden run (docx-gap): a column of
// them is the spacer between tables laid side by side, which
// prepareImportedHtml splits apart. mammoth reads a cell's properties right
// before it makes the cell, so what is read is handed straight to it.
function cellFills(nodes, documents) {
  const first = nodes.Element.prototype.first;
  const makeCell = documents.TableCell;
  if (typeof makeCell !== "function") throw new Error("table cells not found");
  const makeTable = documents.Table;
  if (typeof makeTable !== "function") throw new Error("tables not found");
  let fill = null;
  let gap = false;
  let sides = null;
  // The tables being read, innermost last: a table's properties are read
  // before its cells and the table is made after them.
  const tables = [];
  nodes.Element.prototype.first = function (name) {
    if (name === "w:sdtContent" && this.name === "w:sdt" && isContents(this)) {
      return undefined;
    }
    const found = first.call(this, name);
    if (name === "w:tcPr" && this.name === "w:tc") {
      fill = fillOf(found);
      gap = !fill && hidesRules(found);
      sides = bordersOf(found && found.first("w:tcBorders"), CELL_SIDES);
    }
    if (name === "w:tblPr" && this.name === "w:tbl") {
      tables.push(tableSpec(this, found));
    }
    return found;
  };
  documents.TableCell = function (children, options) {
    const marked = [];
    if (fill) marked.push({ text: fill, style: "docx-cell" });
    else if (gap) marked.push({ text: "gap", style: "docx-gap" });
    if (sides) marked.push({ text: sides, style: "docx-borders" });
    fill = null;
    gap = false;
    sides = null;
    return makeCell(withRuns(children, marked), options);
  };
  documents.Table = function (children, options) {
    const spec = tables.pop();
    const row = children[0];
    const cell = row && row.children && row.children[0];
    if (!spec || !cell || !cell.children) return makeTable(children, options);
    const withCell = Object.assign({}, cell, {
      children: withRuns(cell.children, [{ text: spec, style: "docx-table" }]),
    });
    const withRow = Object.assign({}, row, {
      children: [withCell].concat(row.children.slice(1)),
    });
    return makeTable([withRow].concat(children.slice(1)), options);
  };
  // Hidden runs put at the start of the first paragraph among children.
  function withRuns(children, marked) {
    const index = marked.length
      ? children.findIndex((child) => child.type === "paragraph")
      : -1;
    if (index < 0) return children;
    const runs = marked.map((mark) =>
      documents.Run([documents.Text(mark.text)], { styleName: mark.style }));
    const paragraph = children[index];
    const withRun = children.slice();
    withRun[index] = Object.assign({}, paragraph, {
      children: runs.concat(paragraph.children),
    });
    return withRun;
  }
}
// The width the text takes on the page, in twentieths of a point: the
// page's less its side margins, from the body's last section; A4 with
// margins of 3 cm when the document says nothing.
let textWidth = 8504;
function readTextWidth(reader) {
  const read = reader.readXmlFromZipFile;
  reader.readXmlFromZipFile = function (file, part) {
    return read.call(this, file, part).then((document) => {
      const body = document && document.first && document.first("w:body");
      const sections = body
        ? body.children.filter((child) => child.name === "w:sectPr")
        : [];
      const section = sections[sections.length - 1];
      if (section) {
        const size = section.first("w:pgSz");
        const margins = section.first("w:pgMar");
        const page = twips(size && size.attributes["w:w"]);
        const left = twips(margins && margins.attributes["w:left"]) || 0;
        const right = twips(margins && margins.attributes["w:right"]) || 0;
        if (page && page - left - right > 1000) textWidth = page - left - right;
      }
      return document;
    });
  };
}
function twips(value) {
  const n = parseFloat(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}
const CELL_SIDES = [["top", "w:top"], ["left", "w:left", "w:start"],
  ["bottom", "w:bottom"], ["right", "w:right", "w:end"]];
const TABLE_SIDES = CELL_SIDES.concat([["insideH", "w:insideH"],
  ["insideV", "w:insideV"]]);
// The sides a borders element sets, as "top=thick;left=none": a rule
// hidden (none, or as white as no fill), thick (from 1.5 pt) or thin; and
// the colour of the first rule shown in one ("color=1f3864"), unless it is
// black or near it, which the template's own colour stands for. Sides it
// leaves out are not written; null when it sets none.
function bordersOf(borders, sides) {
  if (!borders) return null;
  const out = [];
  let colour = null;
  for (const [side, ...names] of sides) {
    let border = null;
    for (const name of names) border = border || borders.first(name);
    if (!border) continue;
    const size = parseFloat(border.attributes["w:sz"]);
    const hidden = hiddenBorder(border);
    const style = hidden ? "none"
      : Number.isFinite(size) && size >= 12 ? "thick" : "thin";
    out.push(side + "=" + style);
    const value = border.attributes["w:color"];
    const light = luminanceOf(value);
    if (!hidden && !colour && light !== null && light >= 0.02) {
      colour = value.toLowerCase();
    }
  }
  if (colour) out.push("color=" + colour);
  return out.length ? out.join(";") : null;
}
// A table's width in percent of the text's and its place, and the borders
// it sets, as "w=48;a=center;top=thin;...". Its width as Word stores it
// (twentieths of a point, fiftieths of a percent or a percentage), or else
// the sum of its columns; its place from its alignment or, without one,
// from its indent: centred when the space left and right is about the same.
// A table about as wide as the text says no width.
function tableSpec(table, properties) {
  const parts = [];
  const width = properties && properties.first("w:tblW");
  const type = width && width.attributes["w:type"];
  const value = width && width.attributes["w:w"];
  let percent = null;
  if (type === "pct" && typeof value === "string") {
    percent = /%$/.test(value) ? parseFloat(value) : parseFloat(value) / 50;
  } else {
    let twentieths = type === "dxa" ? twips(value) : null;
    if (!twentieths) {
      const grid = table.first("w:tblGrid");
      const columns = grid
        ? grid.children.filter((child) => child.name === "w:gridCol")
        : [];
      const sum = columns.reduce(
        (total, column) => total + (twips(column.attributes["w:w"]) || 0), 0);
      twentieths = sum || null;
    }
    if (twentieths) percent = (twentieths / textWidth) * 100;
  }
  if (Number.isFinite(percent) && percent > 0 && percent < 95) {
    percent = Math.max(10, Math.round(percent));
    parts.push("w=" + percent);
    const jc = properties && properties.first("w:jc");
    const align = jc && jc.attributes["w:val"];
    let place = align === "center" ? "center"
      : align === "right" || align === "end" ? "right" : null;
    if (!place) {
      const indent = properties && properties.first("w:tblInd");
      const before = ((indent && twips(indent.attributes["w:w"])) || 0) / textWidth * 100;
      const after = 100 - percent - before;
      if (before > 5 && Math.abs(before - after) <= 10) place = "center";
      else if (before > 5 && after <= 5) place = "right";
    }
    if (place) parts.push("a=" + place);
  }
  const sides = bordersOf(properties && properties.first("w:tblBorders"), TABLE_SIDES);
  if (sides) parts.push(sides);
  return parts.length ? parts.join(";") : null;
}
function isContents(sdt) {
  const properties = sdt.first("w:sdtPr");
  const part = properties && properties.first("w:docPartObj");
  const gallery = part && part.first("w:docPartGallery");
  const value = gallery && gallery.attributes["w:val"];
  return typeof value === "string" && value.toLowerCase() === "table of contents";
}
// A cell's fill by its relative luminance, with its colour: "dark:rrggbb"
// below mid grey, "light:rrggbb" for any other colour short of white, null
// for none.
function fillOf(properties) {
  const shading = properties && properties.first("w:shd");
  const fill = shading && shading.attributes["w:fill"];
  const value = luminanceOf(fill);
  if (value === null) return null;
  if (value < 0.4) return "dark:" + fill.toLowerCase();
  return value < 0.97 ? "light:" + fill.toLowerCase() : null;
}
// The relative luminance of a "rrggbb" colour, null for anything else
// ("auto" included).
function luminanceOf(colour) {
  if (typeof colour !== "string" || !/^[0-9a-fA-F]{6}$/.test(colour)) return null;
  const channel = (offset) => {
    const value = parseInt(colour.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}
// Whether a cell's own top and bottom borders both do not show: none, or as
// white as fillOf's no fill. A border the cell leaves to the table ("auto"
// is black, and a missing one is the table's) shows.
function hidesRules(properties) {
  const borders = properties && properties.first("w:tcBorders");
  return !!borders && hiddenBorder(borders.first("w:top")) &&
    hiddenBorder(borders.first("w:bottom"));
}
function hiddenBorder(border) {
  if (!border) return false;
  const style = border.attributes["w:val"];
  if (style === "nil" || style === "none") return true;
  const value = luminanceOf(border.attributes["w:color"]);
  return value !== null && value >= 0.97;
}
// Text formatted as all caps is shown in capitals: write it so.
function upperCaseRun(run) {
  if (!run.isAllCaps) return run;
  return Object.assign({}, run, {
    isAllCaps: false,
    children: run.children.map((child) =>
      child.type === "text"
        ? Object.assign({}, child, { value: child.value.toLocaleUpperCase("es") })
        : child),
  });
}
`;

/**
 * The converter process (CommonJS, run with `node -e`). It reads the DOCX from
 * stdin, loads mammoth from the path in argv and writes one JSON header line,
 * followed by the HTML when the conversion succeeded. Images are dropped, so
 * they are never read or inlined, and a style map embedded in the file is
 * ignored: only STYLE_MAP decides which elements come out. Numbered
 * paragraphs get their Word numbers and text in all caps is capitalized
 * (NUMBERING_SCRIPT). On Linux it asks to be the first process the kernel
 * kills when memory runs out.
 */
const CONVERTER_SCRIPT = `"use strict";
if (process.platform === "linux") {
  try {
    require("node:fs").writeFileSync("/proc/self/oom_score_adj", "1000");
  } catch {}
}
const path = require("node:path");
const [entry, settings] = process.argv.slice(1);
const options = JSON.parse(settings);
const input = [];
function reply(header, body) {
  const head = Buffer.from(JSON.stringify(header) + "\\n", "utf8");
  process.stdout.write(body ? Buffer.concat([head, body]) : head);
}
${NUMBERING_SCRIPT}
${MATH_SCRIPT}
process.stdin.on("data", (chunk) => input.push(chunk));
process.stdin.on("end", () => {
  let mammoth;
  let documents;
  try {
    // mammoth's own modules, the ones its reader and converter use. Its
    // reader of document.xml is wrapped before mammoth binds it (readMath).
    const lib = path.dirname(entry);
    readMath(
      require(path.join(lib, "docx", "office-xml-reader.js")),
      require(path.join(lib, "xml", "nodes.js")),
    );
    readTextWidth(require(path.join(lib, "docx", "office-xml-reader.js")));
    readPageBreaksBefore(
      require(path.join(lib, "docx", "office-xml-reader.js")),
      require(path.join(lib, "xml", "nodes.js")),
    );
    mammoth = require(entry);
    wrapNumberingReader(require(path.join(lib, "docx", "numbering-xml.js")));
    const nodes = require(path.join(lib, "xml", "nodes.js"));
    honourOffHeaders(nodes);
    documents = require(path.join(lib, "documents.js"));
    if (typeof documents.Run !== "function" || typeof documents.Text !== "function") {
      throw new Error("document model not found");
    }
    cellFills(nodes, documents);
  } catch {
    reply({ status: "unavailable" });
    return;
  }
  let imagesDropped = false;
  // The pictures the parent stores: each img carries its index here
  // (data-docx-image). Past the count or byte budgets, or one that cannot
  // be read (a linked picture), it is left out and said.
  const images = [];
  let imageBytes = 0;
  const keepImage = async (image) => {
    if (images.length >= options.maxImages) return null;
    let data;
    try {
      data = await image.read();
    } catch {
      return null;
    }
    if (!data || data.length === 0 || data.length > options.maxImageBytes) {
      return null;
    }
    if (imageBytes + data.length > options.maxImagesBytes) return null;
    imageBytes += data.length;
    images.push(data);
    return images.length - 1;
  };
  const labels = mammoth.transforms.paragraph(numberLabels(documents));
  const aligned = mammoth.transforms.paragraph(alignmentRun(documents));
  const paged = mammoth.transforms.paragraph(pageBreakRun(documents));
  const capitals = mammoth.transforms.run(upperCaseRun);
  Promise.resolve()
    .then(() =>
      mammoth.convertToHtml(
        { buffer: Buffer.concat(input.splice(0)) },
        {
          styleMap: options.styleMap,
          externalFileAccess: false,
          includeEmbeddedStyleMap: false,
          // Blank lines stay: Word documents leave room with them, a
          // signature's above all (blankParagraphs in docxHtml.ts).
          ignoreEmptyParagraphs: false,
          transformDocument: (document) =>
            capitals(paged(aligned(labels(document)))),
          convertImage: mammoth.images.imgElement(async (image) => {
            const index = await keepImage(image);
            if (index === null) {
              imagesDropped = true;
              return { src: "" };
            }
            return { src: "", "data-docx-image": String(index) };
          }),
        },
      ),
    )
    .then(
      (result) => {
        const html = Buffer.from(result.value, "utf8");
        if (html.length > options.maxHtmlBytes) reply({ status: "too_large" });
        else {
          reply(
            {
              status: "ok",
              imagesDropped,
              htmlBytes: html.length,
              images: images.map((data) => data.length),
            },
            Buffer.concat([html].concat(images)),
          );
        }
      },
      () => reply({ status: numberingUnsupported ? "unavailable" : "invalid" }),
    );
});
`;

const converterHeaderSchema = z.object({
  status: z.enum(["ok", "invalid", "too_large", "unavailable"]),
  imagesDropped: z.boolean().optional(),
  /** The body is the HTML, then each picture: their sizes in bytes. */
  htmlBytes: z.number().int().min(0).optional(),
  images: z.array(z.number().int().min(1)).max(1_000).optional(),
});

/**
 * The converter's answer split as its header says: never trusted beyond
 * that, so a body whose size does not add up is no answer at all.
 */
function splitBody(
  body: Buffer,
  header: z.infer<typeof converterHeaderSchema>,
  limits: DocxLimits,
): { html: Buffer; images: Buffer[] } | null {
  const sizes = header.images ?? [];
  const htmlBytes = header.htmlBytes ?? body.length;
  const total = sizes.reduce((sum, size) => sum + size, htmlBytes);
  if (
    total !== body.length ||
    htmlBytes > limits.maxHtmlBytes ||
    sizes.length > limits.maxImages ||
    sizes.some((size) => size > limits.maxImageBytes) ||
    total - htmlBytes > limits.maxImagesBytes
  ) {
    return null;
  }
  const images: Buffer[] = [];
  let offset = htmlBytes;
  for (const size of sizes) {
    images.push(body.subarray(offset, offset + size));
    offset += size;
  }
  return { html: body.subarray(0, htmlBytes), images };
}

/**
 * Environment variables the converter process inherits; nothing else.
 * MALLOC_ARENA_MAX keeps glibc to the arenas the image sets (Dockerfile).
 */
const CONVERTER_ENV_KEYS = [
  "PATH",
  "SystemRoot",
  "TEMP",
  "TMP",
  "TMPDIR",
  "MALLOC_ARENA_MAX",
];

export function hasZipSignature(data: Uint8Array): boolean {
  return ZIP_SIGNATURE.every((byte, index) => data[index] === byte);
}

function invalidFileError() {
  return createError({
    statusCode: 415,
    message: "El archivo no parece ser un documento de Word (.docx) válido",
  });
}

function tooLargeError() {
  return createError({
    statusCode: 413,
    message: "El documento es demasiado grande para importarlo",
  });
}

function converterFailedError() {
  return createError({
    statusCode: 500,
    message: "No se ha podido convertir el documento",
  });
}

function tooExtensiveError() {
  return createError({
    statusCode: 422,
    message:
      "El documento es demasiado extenso o tiene párrafos demasiado largos",
  });
}

/**
 * Nothing to import: a blank file, or one whose text sits only where the
 * import does not read it (images, headers, footers, shapes). It shares its
 * 422 with {@link tooExtensiveError}, so `data.reason` tells the client that
 * splitting the file cannot help.
 */
function emptyDocumentError() {
  return httpError(
    422,
    "El documento no contiene texto que se pueda importar",
    { reason: DOCX_EMPTY_REASON },
  );
}

/**
 * The client went away. Nobody receives this answer; 499 is the status
 * proxies log for a request the client closed.
 */
function cancelledError() {
  return createError({
    statusCode: 499,
    message: "La importación se ha cancelado",
  });
}

function invalidFile(): never {
  throw invalidFileError();
}

function tooLarge(): never {
  throw tooLargeError();
}

function tooExtensive(): never {
  throw tooExtensiveError();
}

/** A Buffer view over the same memory, without copying. */
function asBuffer(data: Uint8Array): Buffer {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

/** The lowercase ASCII name of the tag whose name starts at `start`. */
function tagName(html: Buffer, start: number): string {
  let end = start;
  while (end < html.length && end - start < 16) {
    const byte = html[end]!;
    const isNameByte =
      (byte >= 0x61 && byte <= 0x7a) || (byte >= 0x30 && byte <= 0x39);
    if (!isNameByte) break;
    end++;
  }
  return html.toString("latin1", start, end);
}

/**
 * Times an earlier walk read a node or text inside `tables` nested tables:
 * the outermost table read each of its rows, nested ones included, and each
 * row the text of every cell inside it, so text t tables deep was read
 * t(t+1)/2 times. The walk now reads it once; the count is kept so that this
 * change loosens no bound.
 */
function readsAt(tables: number): number {
  return tables === 0 ? 1 : (tables * (tables + 1)) / 2;
}

/**
 * Bounds the work of parsing and walking the converter's HTML, in one pass
 * before linkedom sees it: 413 past `maxHtmlNodes`, 422 past any other limit
 * on the HTML. mammoth writes balanced markup and escapes `<`, `>` and `&` in
 * text and attribute values, so every `<` starts a tag, `</` closes the
 * innermost open element, the first `>` ends the tag, `/>` marks one with no
 * content, such as `<br />`, and every `&` starts an entity.
 */
function inspectHtml(html: Buffer, limits: DocxLimits): void {
  let nodes = 0;
  let depth = 0;
  let tables = 0;
  // Lists open: the walk copies what is inside them. In tables it only does
  // for those of one column, walked like the text around them, but every
  // list counts.
  let lists = 0;
  let blockElements = 0;
  // Mark elements open around the current text, and the marks the walk will
  // create from them: one per open mark element for each text node.
  let markElements = 0;
  let marks = 0;
  let blockText = 0;
  let walkReads = 0;
  let listCopies = 0;

  const addReads = (bytes: number) => {
    walkReads += readsAt(tables) * bytes;
    if (walkReads > limits.maxWalkReads) tooExtensive();
  };
  const addNodes = (count: number) => {
    nodes += count;
    if (nodes > limits.maxHtmlNodes) tooLarge();
    addReads(NODE_READ_BYTES * count);
    if (lists > 0) {
      listCopies += (2 * lists - 1) * count;
      if (listCopies > limits.maxListCopies) tooExtensive();
    }
  };
  // The next `&` not yet counted. It only moves forward, so counting the
  // entities of every run of text and every tag scans the HTML once.
  let nextEntity = html.indexOf(AMPERSAND);
  const entitiesBefore = (end: number) => {
    let count = 0;
    while (nextEntity !== -1 && nextEntity < end) {
      count++;
      nextEntity = html.indexOf(AMPERSAND, nextEntity + 1);
    }
    return count;
  };
  const readText = (start: number, end: number) => {
    // linkedom makes a text node of each entity and of each run of text
    // between them: `a &amp; b` is three.
    const textNodes = 2 * entitiesBefore(end) + 1;
    addNodes(textNodes);
    addReads(end - start);
    blockText += end - start;
    if (blockText > limits.maxBlockTextBytes) tooExtensive();
    if (markElements > 0) {
      marks += markElements * textNodes;
      if (marks > limits.maxMarks) tooExtensive();
    }
  };

  let textStart = 0;
  let index = html.indexOf(LESS_THAN);
  while (index !== -1) {
    if (index > textStart) readText(textStart, index);
    const end = html.indexOf(GREATER_THAN, index);
    if (end === -1) invalidFile();
    // Entities in attribute values are decoded while parsing; each counts
    // as a node.
    const attributeEntities = entitiesBefore(end);
    if (attributeEntities > 0) addNodes(attributeEntities);
    if (html[index + 1] === SLASH) {
      depth--;
      const name = tagName(html, index + 2);
      if (name === "table") tables--;
      else if (LIST_ELEMENTS.has(name)) lists--;
      else if (MARK_ELEMENTS.has(name)) markElements--;
    } else {
      addNodes(1);
      const name = tagName(html, index + 1);
      const isBlock = tables === 0 && BLOCK_ELEMENTS.has(name);
      // Rows of nested tables count too: the outer table's walk visits them.
      if (name === "tr" || isBlock) {
        if (++blockElements > limits.maxBlockElements) tooExtensive();
      }
      // A block's text starts at its element, or at a row of the outermost
      // table, which takes in everything nested in it.
      if (isBlock || (name === "tr" && tables === 1)) blockText = 0;
      // An element with no content (`<br />`) opens nothing.
      if (html[end - 1] !== SLASH) {
        if (++depth > limits.maxHtmlDepth) tooExtensive();
        if (name === "table") tables++;
        else if (LIST_ELEMENTS.has(name)) lists++;
        else if (MARK_ELEMENTS.has(name)) markElements++;
      }
    }
    textStart = end + 1;
    index = html.indexOf(LESS_THAN, textStart);
  }
  // linkedom keeps text after the last tag too, though the walk ignores it.
  if (html.length > textStart) readText(textStart, html.length);
}

/**
 * A fresh block id: a lowercase letter and 23 lowercase letters or digits,
 * like the cuid2 ids the editor mints, from the system CSPRNG. The modulo
 * bias leaves more than 120 bits of entropy. cuid2's createId costs about
 * 0.35 ms each, which for 3,000 blocks held the event loop for a second.
 */
function newBlockId(): string {
  const bytes = randomBytes(BLOCK_ID_LENGTH);
  let id = BLOCK_ID_ALPHABET[bytes[0]! % 26]!;
  for (let index = 1; index < BLOCK_ID_LENGTH; index++) {
    id += BLOCK_ID_ALPHABET[bytes[index]! % BLOCK_ID_ALPHABET.length]!;
  }
  return id;
}

/**
 * Upper bound on the entries JSZip will read: each central directory record
 * starts with this signature, so there cannot be more records than matches.
 * Checked before JSZip parses the archive, whose cost grows with the count.
 */
function exceedsEntryLimit(data: Buffer, maxEntries: number): boolean {
  let count = 0;
  for (
    let index = data.indexOf(CENTRAL_FILE_HEADER);
    index !== -1;
    index = data.indexOf(CENTRAL_FILE_HEADER, index + 1)
  ) {
    if (++count > maxEntries) return true;
  }
  return false;
}

/**
 * JSZip's CompressedObject for an entry, or null for an entry whose headers
 * declare it empty. For those JSZip discards the stored bytes, whatever they
 * are, and keeps a promise of an empty string instead (lib/object.js,
 * `isCompressedEmpty`), so neither this process nor mammoth, which reads the
 * archive through the same JSZip, ever inflates them. Word does not write
 * empty parts, but other generators and re-zipping tools do.
 */
function entryData(file: JSZip.JSZipObject): LoadedEntryData | null {
  const data = (file as unknown as { _data?: unknown })._data;
  if (!data || typeof data !== "object") invalidFile();
  if (typeof (data as { then?: unknown }).then === "function") return null;
  return data as LoadedEntryData;
}

function declaredSize(data: LoadedEntryData): number {
  const size = data.uncompressedSize;
  if (typeof size !== "number" || !Number.isFinite(size) || size < 0) {
    invalidFile();
  }
  return size;
}

/**
 * The real content of an entry, inflating at most `budget` bytes. Answers 413
 * past the budget and 415 for corrupt data or an unknown method.
 */
function realContent(data: LoadedEntryData, budget: number): Uint8Array {
  const content = data.compressedContent;
  if (!(content instanceof Uint8Array)) invalidFile();
  const magic = data.compression?.magic;
  if (magic === STORE_MAGIC) {
    if (content.byteLength > budget) tooLarge();
    return content;
  }
  if (magic !== DEFLATE_MAGIC) invalidFile();
  try {
    // maxOutputLength must be positive; a non-empty entry with no budget left
    // still fails the size check below.
    return inflateRawSync(content, { maxOutputLength: Math.max(budget, 1) });
  } catch (error) {
    if ((error as { code?: unknown }).code === "ERR_BUFFER_TOO_LARGE") {
      tooLarge();
    }
    invalidFile();
  }
}

/**
 * Inflates every entry with the budget in `limits` before anything else reads
 * the archive, and returns the main document and comments parts. An entry
 * whose real size differs from the declared one is refused: JSZip, and so
 * mammoth, would fail on it after inflating it whole.
 */
function inspectEntries(
  zip: JSZip,
  limits: DocxLimits,
): { documentXml: string; commentsXml: string | null } {
  const entries = Object.values(zip.files).filter((file) => !file.dir);

  let declaredTotal = 0;
  for (const file of entries) {
    const data = entryData(file);
    if (data) declaredTotal += declaredSize(data);
  }
  // Honest archives over the budget are refused without inflating anything.
  if (declaredTotal > limits.maxUncompressedBytes) tooLarge();

  let remaining = limits.maxUncompressedBytes;
  let documentXml: string | null = null;
  let commentsXml: string | null = null;
  for (const file of entries) {
    const data = entryData(file);
    // Declared empty: nothing to inflate, and an empty main part is refused
    // below as a missing one.
    if (!data) continue;
    const content = realContent(data, remaining);
    if (content.byteLength > remaining) tooLarge();
    if (content.byteLength !== declaredSize(data)) invalidFile();
    remaining -= content.byteLength;

    if (file.name === DOCUMENT_PART) {
      documentXml = asBuffer(content).toString("utf8");
    } else if (file.name === COMMENTS_PART) {
      commentsXml = asBuffer(content).toString("utf8");
    }
  }
  if (documentXml === null) invalidFile();
  return { documentXml, commentsXml };
}

async function inspectArchive(
  data: Buffer,
  limits: DocxLimits,
): Promise<{ warnings: Set<DocxWarning> }> {
  if (exceedsEntryLimit(data, limits.maxEntries)) tooLarge();
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    invalidFile();
  }
  if (!zip.file(DOCUMENT_PART)) invalidFile();
  const { documentXml, commentsXml } = inspectEntries(zip, limits);

  const warnings = new Set<DocxWarning>();
  if (TRACKED_CHANGE_PATTERN.test(documentXml)) warnings.add("tracked_changes");
  if (commentsXml !== null && COMMENT_PATTERN.test(commentsXml)) {
    warnings.add("comments");
  }
  if (losesGraphic(documentXml)) warnings.add("images_dropped");
  if (HIGHLIGHT_PATTERN.test(documentXml)) warnings.add("highlight");
  return { warnings };
}

let runningConversions = 0;
const waitingConversions: (() => void)[] = [];
/** Users with a conversion running or waiting. */
const conversionOwners = new Set<string>();

/**
 * Waits until a finishing conversion hands this one its slot. When `signal`
 * aborts first, the conversion leaves the queue at once, frees `owner` to
 * import again and answers 499.
 */
function waitForSlot(owner: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      const position = waitingConversions.indexOf(handOver);
      if (position !== -1) waitingConversions.splice(position, 1);
      conversionOwners.delete(owner);
      reject(cancelledError());
    };
    // Called once this waiter has been taken off the queue.
    const handOver = () => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    waitingConversions.push(handOver);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Runs `task` once fewer than MAX_RUNNING_CONVERSIONS are running, so
 * concurrent imports cannot multiply the converter's memory. Answers 429 when
 * `owner` already has a conversion running or waiting, so one user cannot
 * hold the queue, and when the queue is full; 499 when `signal` aborts before
 * the task starts. The slot is taken synchronously, before any await.
 */
async function withConversionSlot<T>(
  owner: string,
  signal: AbortSignal | undefined,
  task: () => Promise<T>,
): Promise<T> {
  if (signal?.aborted) throw cancelledError();
  if (conversionOwners.has(owner)) {
    throw createError({
      statusCode: 429,
      message: "Ya tienes una importación en curso; espera a que termine",
    });
  }
  if (runningConversions < MAX_RUNNING_CONVERSIONS) {
    runningConversions++;
    conversionOwners.add(owner);
  } else if (waitingConversions.length < MAX_WAITING_CONVERSIONS) {
    conversionOwners.add(owner);
    // The slot is handed over by the task that releases it.
    await waitForSlot(owner, signal);
  } else {
    throw createError({
      statusCode: 429,
      message:
        "Hay demasiadas importaciones en curso; inténtalo de nuevo en unos segundos",
    });
  }
  try {
    return await task();
  } finally {
    conversionOwners.delete(owner);
    const next = waitingConversions.shift();
    if (next) next();
    else runningConversions--;
  }
}

let mammothEntry: string | undefined;

function converterEnv(): NodeJS.ProcessEnv {
  return pickEnv(CONVERTER_ENV_KEYS);
}

/**
 * Converts the DOCX to HTML with mammoth in a separate Node process limited
 * to `converterHeapMb` of heap and `converterTimeoutMs` of wall clock. The
 * process gets neither NODE_OPTIONS nor this process's flags or secrets. 413
 * when it runs out of heap or time or returns too much HTML, 415 when mammoth
 * rejects the file, 500 when the process cannot run at all. When
 * `abortSignal` aborts, the process is killed and the conversion answers 499.
 */
function runConverter(
  data: Buffer,
  limits: DocxLimits,
  abortSignal?: AbortSignal,
): Promise<{ html: Buffer; images: Buffer[]; imagesDropped: boolean }> {
  return new Promise((resolve, reject) => {
    if (abortSignal?.aborted) {
      reject(cancelledError());
      return;
    }
    let child: ReturnType<typeof spawn>;
    try {
      mammothEntry ??= createRequire(import.meta.url).resolve("mammoth");
      child = spawn(
        process.execPath,
        [
          `--max-old-space-size=${limits.converterHeapMb}`,
          "-e",
          CONVERTER_SCRIPT,
          mammothEntry,
          JSON.stringify({
            styleMap: STYLE_MAP,
            maxHtmlBytes: limits.maxHtmlBytes,
            maxImages: limits.maxImages,
            maxImageBytes: limits.maxImageBytes,
            maxImagesBytes: limits.maxImagesBytes,
          }),
        ],
        {
          env: converterEnv(),
          stdio: ["pipe", "pipe", "ignore"],
          windowsHide: true,
        },
      );
    } catch (error) {
      logError("docx.converter", error);
      reject(converterFailedError());
      return;
    }
    // The room's requests come first; the conversion takes what CPU is left,
    // but ahead of a PDF render (pdfRender.ts, priority 10), which may run
    // at the same time: someone waits for the import, under a wall-clock
    // limit (converterTimeoutMs), and at 10 too it would get half the CPU.
    if (child.pid !== undefined) {
      try {
        setPriority(child.pid, 5);
      } catch {
        // Not allowed here: it runs at the app's priority.
      }
    }

    const output: Buffer[] = [];
    let received = 0;
    let settled = false;
    const timer = setTimeout(
      () => abort(tooLargeError()),
      limits.converterTimeoutMs,
    );
    const onAbort = () => abort(cancelledError());
    const settle = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      abortSignal?.removeEventListener("abort", onAbort);
      action();
    };
    const abort = (error: Error) => {
      settle(() => reject(error));
      child.kill("SIGKILL");
    };
    abortSignal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (error) => {
      logError("docx.converter", error);
      abort(converterFailedError());
    });
    // The process may exit before reading all of stdin (out of heap, say);
    // its exit decides the outcome, so a broken pipe is not an error here.
    child.stdin?.on("error", () => {});
    child.stdout?.on("error", () => {});
    child.stdout?.on("data", (chunk: Buffer) => {
      if (settled) return;
      received += chunk.length;
      // The header line is a few hundred bytes at most.
      if (received > limits.maxHtmlBytes + limits.maxImagesBytes + 16_384) {
        abort(tooLargeError());
        return;
      }
      output.push(chunk);
    });
    child.on("close", (code, signal) => {
      settle(() => {
        const bytes = Buffer.concat(output);
        const newline = bytes.indexOf(NEWLINE);
        let header: z.infer<typeof converterHeaderSchema> | null = null;
        if (newline !== -1) {
          try {
            const parsed = converterHeaderSchema.safeParse(
              JSON.parse(bytes.subarray(0, newline).toString("utf8")),
            );
            if (parsed.success) header = parsed.data;
          } catch {
            header = null;
          }
        }
        const parts =
          header?.status === "ok" && code === 0
            ? splitBody(bytes.subarray(newline + 1), header, limits)
            : null;
        if (header?.status === "ok" && code === 0 && !parts) {
          logWarn("docx.converter", { reason: "body does not add up" });
          reject(invalidFileError());
        } else if (parts) {
          resolve({ ...parts, imagesDropped: header?.imagesDropped === true });
        } else if (header?.status === "invalid") {
          reject(invalidFileError());
        } else if (header?.status === "unavailable") {
          logError("docx.converter", new Error("mammoth could not be loaded"));
          reject(converterFailedError());
        } else {
          // No answer: almost always the heap ceiling, which aborts the process.
          if (!header) logWarn("docx.converter", { code, signal });
          reject(tooLargeError());
        }
      });
    });

    child.stdin?.end(data);
  });
}

/** Lets the event loop run whatever is waiting, timers and I/O included. */
function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export interface ConvertDocxOptions {
  /** The user importing: each may have one conversion running or waiting. */
  owner: string;
  /**
   * Aborts when the client goes away: a queued conversion then leaves the
   * queue and a running one stops, answering 499.
   */
  signal?: AbortSignal;
  limits?: DocxLimits;
  /**
   * The title of the document the import is for: a Word title that repeats
   * it is left out of the text.
   */
  documentTitle?: string;
  /**
   * Stores one of the file's pictures for the document and says what it
   * became, or null when it could not (it is then left out). Without it,
   * pictures are left out.
   */
  storeImage?: (data: Buffer) => Promise<StoredDocxImage | null>;
}

export interface StoredDocxImage {
  asset: string;
  width: number;
  height: number;
}

/**
 * Points each picture the converter kept (`img[data-docx-image]`) at the
 * image stored for it (`data-asset`, with its size), one at a time; one not
 * stored is removed. Says whether any was left out and whether any stored
 * one has no description.
 */
async function attachImages(
  document: Document,
  images: Buffer[],
  storeImage: ConvertDocxOptions["storeImage"],
  signal: AbortSignal | undefined,
): Promise<{ dropped: boolean; withoutAlt: boolean }> {
  let dropped = false;
  let withoutAlt = false;
  for (const img of Array.from(
    document.querySelectorAll("img[data-docx-image]"),
  )) {
    if (signal?.aborted) throw cancelledError();
    const data = images[Number(img.getAttribute("data-docx-image"))];
    img.removeAttribute("data-docx-image");
    const stored = data && storeImage ? await storeImage(data) : null;
    if (!stored) {
      dropped = true;
      img.remove();
      continue;
    }
    img.setAttribute("data-asset", stored.asset);
    img.setAttribute("width", String(stored.width));
    img.setAttribute("height", String(stored.height));
    if (!(img.getAttribute("alt") ?? "").trim()) withoutAlt = true;
  }
  // Pictures the converter could not keep left an empty img behind.
  for (const img of Array.from(
    document.querySelectorAll("img:not([data-asset])"),
  )) {
    img.remove();
  }
  return { dropped, withoutAlt };
}

/**
 * Converts a DOCX file to blocks with fresh ids. Throws 415 when the file is
 * not a DOCX, 413 when it is too large, 429 when the user already has an
 * import running or too many are, and 422 when it holds no usable text or
 * exceeds the content limits.
 */
export async function convertDocx(
  data: Buffer,
  {
    owner,
    signal,
    limits = DOCX_LIMITS,
    documentTitle,
    storeImage,
  }: ConvertDocxOptions,
): Promise<DocxImportDto> {
  if (!hasZipSignature(data)) invalidFile();

  const { blocks, warnings } = await withConversionSlot(
    owner,
    signal,
    async () => {
      // Aborted between being handed the slot and starting.
      if (signal?.aborted) throw cancelledError();
      const { warnings } = await inspectArchive(data, limits);
      const { html, images, imagesDropped } = await runConverter(
        data,
        limits,
        signal,
      );
      if (imagesDropped) warnings.add("images_dropped");
      inspectHtml(html, limits);

      const { document } = parseHTML(
        `<!doctype html><html><body>${html.toString("utf8")}</body></html>`,
      );
      // Parsing, walking and validating each block the event loop; a turn
      // between them lets other requests through.
      await nextTurn();
      if (signal?.aborted) throw cancelledError();
      const attached = await attachImages(
        document as unknown as Document,
        images,
        storeImage,
        signal,
      );
      if (attached.dropped) warnings.add("images_dropped");
      if (attached.withoutAlt) warnings.add("images_without_alt");
      prepareImportedHtml(document as unknown as Document, {
        documentTitle,
        onTablesSplit: () => warnings.add("tables_split"),
        onFormulaDropped: () => warnings.add("formulas_dropped"),
      });
      let produced = 0;
      const blocks = htmlElementToBlocks(
        document.body as unknown as Element,
        () => {
          // Stops the walk at the first block past the limit.
          if (++produced > limits.maxBlocks) tooExtensive();
          return newBlockId();
        },
        {
          onTableFlattened: () => warnings.add("tables_flattened"),
          onImageDropped: () => warnings.add("images_in_tables"),
          // Tables, rows and cells are no blocks: they do not count.
          newTableId: newBlockId,
        },
      );
      return { blocks, warnings };
    },
  );

  await nextTurn();
  if (blocks.length === 0) throw emptyDocumentError();
  const parsed = blocksSchema.safeParse(blocks);
  if (!parsed.success) tooExtensive();

  const order: DocxWarning[] = [
    "tracked_changes",
    "comments",
    "images_dropped",
    "images_in_tables",
    "images_without_alt",
    "tables_flattened",
    "tables_split",
    "formulas_dropped",
    "highlight",
  ];
  return {
    blocks: parsed.data,
    warnings: order.filter((warning) => warnings.has(warning)),
  };
}
