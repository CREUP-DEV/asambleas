import type { Content, TDocumentDefinitions } from "pdfmake/interfaces";
import { PDF_OUTLINE_KEY } from "./brandOutline";
import { PDF_FORMULA_KEY } from "./formulaSvg";

/**
 * pdfmake definitions that cross into the render process (pdfRender.ts) as
 * JSON. pdfmake lays a PDF out synchronously, seconds for a long text, so it
 * runs in a separate Node process while the builders (pdfBuilder.ts) stay
 * here: building a definition takes milliseconds.
 *
 * A definition carries functions: the letterhead of every page, the table
 * layouts and the rule that keeps a heading with the text after it. Each is
 * made here from a spec (`pdfFunction`), which the serializer writes in its
 * place and the render process turns back into the same function
 * (PDF_FUNCTIONS_SCRIPT, the one copy of `materialize` outside this file).
 * Anything else JSON cannot carry (an untagged function, a Buffer, a Date, a
 * class instance) makes serializing throw, so a builder change never drops
 * part of a PDF in silence. A letterhead outline left as a placeholder
 * (`PDF_OUTLINE_KEY`, brandOutline.ts) or a formula left as one
 * (`PDF_FORMULA_KEY`, formulaSvg.ts) crosses as plain data, and the render
 * process draws it as it reads the definition (parseDefinition). A
 * formula's LaTeX source crosses as typed, never through pdfText.
 */

/** Where the footer's page count puts the page and the total. */
export const PAGE_NUMBER_MARK = String.fromCharCode(0xe000);
export const PAGE_TOTAL_MARK = String.fromCharCode(0xe001);

export type PdfFunctionSpec =
  /** Returns `value` whatever it is called with (table layouts). */
  | { kind: "constant"; value: string | number | boolean | null }
  /**
   * Returns `values[i]` for the index it is called with, `fallback` past
   * them (the width of a table's i-th rule).
   */
  | { kind: "byIndex"; values: number[]; fallback: number }
  /**
   * A page's background, header or footer: `cover` on the first page when
   * `coverFirst`, `page` on the others, as fresh copies (pdfmake writes into
   * the nodes it gets). Page counts start after `firstPage` pages; a `text`
   * equal to PAGE_NUMBER_MARK or PAGE_TOTAL_MARK takes the number.
   */
  | {
      kind: "page";
      coverFirst: boolean;
      firstPage: number;
      cover: Content | null;
      page: Content | null;
    }
  /** pageBreakBefore: a heading at the foot of a page moves to the next. */
  | { kind: "keepHeadingWithNext" };

/**
 * The styles of the cell of a framed heading (content.ts's headingNode): the
 * burgundy bar of level 1 and the box of level 3.
 */
const FRAMED_HEADING_STYLES: readonly unknown[] = ["barHeading", "boxHeading"];

/** The key the serialized definition writes a function's spec under. */
export const PDF_FUNCTION_KEY = "$pdfFunction";

// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
const specs = new WeakMap<Function, PdfFunctionSpec>();

function fillPageNumbers(node: unknown, page: number, total: number): void {
  if (Array.isArray(node)) {
    for (const item of node) fillPageNumbers(item, page, total);
    return;
  }
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const value = record[key];
    if (key === "text" && value === PAGE_NUMBER_MARK) {
      record[key] = String(page);
    } else if (key === "text" && value === PAGE_TOTAL_MARK) {
      record[key] = String(total);
    } else {
      fillPageNumbers(value, page, total);
    }
  }
}

function materialize(spec: PdfFunctionSpec) {
  switch (spec.kind) {
    case "constant":
      return () => spec.value;
    case "byIndex":
      return (index: number) => spec.values[index] ?? spec.fallback;
    case "page":
      return (page: number, total: number) => {
        const template = spec.coverFirst && page === 1 ? spec.cover : spec.page;
        if (template === null) return null;
        const node = structuredClone(template);
        fillPageNumbers(node, page - spec.firstPage, total - spec.firstPage);
        return node;
      };
    case "keepHeadingWithNext":
      // A framed heading (levels 1 and 3) is a one-cell table, and its own
      // cell is among the nodes after it: that one does not count.
      return (
        node: { headlineLevel?: unknown },
        queries: { getFollowingNodesOnPage(): { style?: unknown }[] },
      ) =>
        node.headlineLevel !== undefined &&
        queries
          .getFollowingNodesOnPage()
          .every((next) => FRAMED_HEADING_STYLES.includes(next.style));
  }
}

/** The function `spec` describes, tagged so that it serializes. */
export function pdfFunction<T>(spec: PdfFunctionSpec): T {
  const fn = materialize(spec);
  specs.set(fn, spec);
  return fn as T;
}

/** A table layout whose every entry is a constant. */
export function constantLayout<T extends string>(
  values: Record<T, string | number | boolean | null>,
): Record<T, () => string | number | boolean | null> {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      pdfFunction({
        kind: "constant",
        value: value as string | number | boolean | null,
      }),
    ]),
  ) as Record<T, () => string | number | boolean | null>;
}

const LIGATURES = /[\uFB00-\uFB06]/g;

/**
 * `text` with the ligature characters U+FB00-FB06 (ﬀ, ﬁ, ﬂ, ﬃ, ﬄ, ﬅ, ﬆ),
 * common in text pasted from a PDF, spelled out in their letters: the
 * embedded Raleway has no glyph for them and pdfmake would draw a box. Only
 * those: a full NFKC would also change ª, º, ² or ½.
 */
export function expandLigatures(text: string): string {
  return text.replace(LIGATURES, (ligature) => ligature.normalize("NFKC"));
}

/**
 * The hyphen (U+2010) and the non-breaking hyphen (U+2011): Raleway draws
 * neither, so they print as the hyphen-minus it has. The non-breaking one
 * loses its meaning there (accepted, it printed as a box before): pdfmake
 * may break a line after the hyphen-minus, so «2025‑2026» can wrap at it.
 */
const HYPHENS = /[\u2010\u2011]/g;

/** What every string of a definition becomes: letters Raleway draws. */
export function pdfText(text: string): string {
  return expandLigatures(text).replace(HYPHENS, "-");
}

/**
 * The family of Raleway's latin-ext cut (pdfmake.ts registers it next to
 * Raleway): the letters the embedded Raleway, a latin subset, has no glyph
 * for (ć, ł, ő, č, ş...).
 */
export const RALEWAY_EXT_FAMILY = "RalewayExt";

/**
 * The code points the latin-ext cut draws and Raleway does not: the
 * latin-ext unicode-range of @fontsource/raleway, less the few the latin
 * file has too (U+0102, U+0131, U+0152-0153). pdfSerial.test.ts checks it
 * against both files. The signs neither cut draws go to SYMBOLS_FAMILY.
 */
const LATIN_EXT_SOURCE =
  "\u0100\u0101\u0103-\u0130\u0132-\u0151\u0154-\u02BA\u02BD-\u02C5\u02C7-\u02CC" +
  "\u02CE-\u02D7\u02DD-\u02FF\u1D00-\u1DBF\u1E00-\u1E9F\u1EF2-\u1EFF\u2020" +
  "\u20A0-\u20AB\u20AD-\u20C0\u2113\u2C60-\u2C7F\uA720-\uA7FF";
export const LATIN_EXT = new RegExp(`[${LATIN_EXT_SOURCE}]`, "u");

/**
 * The family of the sign font (pdfmake.ts registers Liberation Sans under
 * it): the signs neither Raleway cut has a glyph for (≥, ≤, ≠, →, ←, ↔...).
 */
export const SYMBOLS_FAMILY = "LiberationSans";

/**
 * The code points Liberation Sans draws in its four styles and neither
 * Raleway cut does, from U+2000 to U+2BFF (general punctuation, letterlike
 * symbols, number forms, arrows, mathematical operators, box drawing,
 * geometric shapes): pdfSerial.test.ts checks it against every file. Not
 * U+2010 and U+2011, which pdfText spells as «-» first, nor ⇒ (U+21D2),
 * which Liberation Sans lacks: it goes to MATH_FAMILY (MATH_RANGES).
 */
const SYMBOL_RANGES: readonly (readonly [number, number])[] = [
  [0x2015, 0x2015],
  [0x2017, 0x2017],
  [0x201b, 0x201b],
  [0x2021, 0x2021],
  [0x2030, 0x2030],
  [0x203c, 0x203c],
  [0x203e, 0x203e],
  [0x207f, 0x207f],
  [0x2105, 0x2105],
  [0x2116, 0x2116],
  // The ohm sign (Ω), not the Greek capital omega (U+03A9) that NFC folds
  // it into: Greek letters are not routed.
  [0x2126, 0x2126],
  [0x212e, 0x212e],
  [0x215b, 0x215e],
  [0x2190, 0x2195],
  [0x21a8, 0x21a8],
  [0x2202, 0x2202],
  [0x2206, 0x2206],
  [0x220f, 0x220f],
  [0x2211, 0x2211],
  [0x2219, 0x221a],
  [0x221e, 0x221f],
  [0x2229, 0x2229],
  [0x222b, 0x222b],
  [0x2248, 0x2248],
  [0x2260, 0x2261],
  [0x2264, 0x2265],
  [0x2302, 0x2302],
  [0x2310, 0x2310],
  [0x2320, 0x2321],
  [0x2500, 0x2500],
  [0x2502, 0x2502],
  [0x250c, 0x250c],
  [0x2510, 0x2510],
  [0x2514, 0x2514],
  [0x2518, 0x2518],
  [0x251c, 0x251c],
  [0x2524, 0x2524],
  [0x252c, 0x252c],
  [0x2534, 0x2534],
  [0x253c, 0x253c],
  [0x2550, 0x256c],
  [0x2580, 0x2580],
  [0x2584, 0x2584],
  [0x2588, 0x2588],
  [0x258c, 0x258c],
  [0x2590, 0x2593],
  [0x25a0, 0x25a1],
  [0x25aa, 0x25ac],
  [0x25b2, 0x25b2],
  [0x25ba, 0x25ba],
  [0x25bc, 0x25bc],
  [0x25c4, 0x25c4],
  [0x25ca, 0x25cb],
  [0x25cf, 0x25cf],
  [0x25d8, 0x25d9],
  [0x25e6, 0x25e6],
  [0x263a, 0x263c],
  [0x2640, 0x2640],
  [0x2642, 0x2642],
  [0x2660, 0x2660],
  [0x2663, 0x2663],
  [0x2665, 0x2666],
  [0x266a, 0x266c],
];

/** SYMBOL_RANGES as a character class's contents (none is special there). */
const SYMBOLS_SOURCE = SYMBOL_RANGES.map(([first, last]) =>
  first === last
    ? String.fromCodePoint(first)
    : `${String.fromCodePoint(first)}-${String.fromCodePoint(last)}`,
).join("");
/** A code point that goes in SYMBOLS_FAMILY (exported for the tests). */
export const SYMBOLS = new RegExp(`[${SYMBOLS_SOURCE}]`, "u");

/**
 * The family of the mathematical sign font (pdfmake.ts registers MathJax's
 * Main font under it, SIL OFL 1.1): the signs neither Raleway cut nor
 * Liberation Sans draws (⇒, ⇐, ⇔, ∀, ∃, ∈, ⊂, ∧, ∨...).
 */
export const MATH_FAMILY = "MathJaxMain";

/**
 * The code points MathJax_Main draws in its regular and bold files (its
 * italics are the regular file, its bold italics the bold one: arrows and
 * operators stand upright) and neither Raleway cut nor Liberation Sans
 * does, from U+2000 to U+2BFF, less the spaces (U+2003-200A) and the
 * combining arrow (U+20D7): pdfSerial.test.ts checks it against every file.
 */
const MATH_RANGES: readonly (readonly [number, number])[] = [
  [0x210f, 0x210f],
  [0x2111, 0x2111],
  [0x2118, 0x2118],
  [0x211c, 0x211c],
  [0x2135, 0x2135],
  [0x2196, 0x2199],
  [0x21a6, 0x21a6],
  [0x21a9, 0x21aa],
  [0x21bc, 0x21bd],
  [0x21c0, 0x21c1],
  [0x21cc, 0x21cc],
  // ⇐ ⇑ ⇒ ⇓ ⇔ ⇕
  [0x21d0, 0x21d5],
  [0x2200, 0x2200],
  [0x2203, 0x2203],
  [0x2205, 0x2205],
  [0x2207, 0x2209],
  [0x220b, 0x220b],
  [0x2213, 0x2213],
  [0x2216, 0x2218],
  [0x221d, 0x221d],
  [0x2220, 0x2220],
  [0x2223, 0x2223],
  [0x2225, 0x2225],
  [0x2227, 0x2228],
  [0x222a, 0x222a],
  [0x223c, 0x223c],
  [0x2240, 0x2240],
  [0x2243, 0x2243],
  [0x2245, 0x2245],
  [0x224d, 0x224d],
  [0x2250, 0x2250],
  [0x226a, 0x226b],
  [0x227a, 0x227b],
  [0x2282, 0x2283],
  [0x2286, 0x2287],
  [0x228e, 0x228e],
  [0x2291, 0x2299],
  [0x22a2, 0x22a5],
  [0x22a8, 0x22a8],
  [0x22c4, 0x22c6],
  [0x22c8, 0x22c8],
  [0x22ee, 0x22ef],
  [0x22f1, 0x22f1],
  [0x2308, 0x230b],
  [0x2322, 0x2323],
  [0x25b3, 0x25b3],
  [0x25b9, 0x25b9],
  [0x25bd, 0x25bd],
  [0x25c3, 0x25c3],
  [0x25ef, 0x25ef],
  [0x2661, 0x2662],
  [0x266d, 0x266f],
  [0x27e8, 0x27e9],
  [0x27f5, 0x27fa],
  [0x27fc, 0x27fc],
  [0x2a3f, 0x2a3f],
  [0x2aaf, 0x2ab0],
];

/** MATH_RANGES as a character class's contents (none is special there). */
const MATH_SOURCE = MATH_RANGES.map(([first, last]) =>
  first === last
    ? String.fromCodePoint(first)
    : `${String.fromCodePoint(first)}-${String.fromCodePoint(last)}`,
).join("");
/** A code point that goes in MATH_FAMILY (exported for the tests). */
export const MATH_SIGNS = new RegExp(`[${MATH_SOURCE}]`, "u");

/**
 * The line height a MATH_FAMILY run asks for, as CSS reads it (the line
 * box `lineHeight × fontSize` high, the font centred in it). MathJax_Main
 * declares a line 0.06 em high (ascent 30, descent 30 per 1000): laid out
 * by its own metrics, a line holding only such signs (a table cell with
 * «⇒») would be flattened and its glyph drawn over the line above. With
 * this the run's box is 1.17 em, under Raleway's 1.174 em, so a line that
 * mixes it with Raleway keeps its height and its baseline.
 */
export const MATH_LINE_HEIGHT = 1.17;

/** A code point that goes in a family other than Raleway. */
const FALLBACK = new RegExp(
  `[${LATIN_EXT_SOURCE}${SYMBOLS_SOURCE}${MATH_SOURCE}]`,
  "u",
);
const FALLBACK_RUNS = new RegExp(
  `([${LATIN_EXT_SOURCE}]+|[${SYMBOLS_SOURCE}]+|[${MATH_SOURCE}]+)`,
  "u",
);

type TextRun =
  | string
  | { text: string; font: string }
  | {
      text: string;
      font: typeof MATH_FAMILY;
      lineHeight: number;
      lineHeightMode: "css";
    };

/**
 * `text` cut where it switches between Raleway and the families that draw
 * what it lacks: the plain parts as strings, the others in
 * RALEWAY_EXT_FAMILY (latin-ext letters), SYMBOLS_FAMILY (signs) or
 * MATH_FAMILY (the signs only MathJax_Main draws, with MATH_LINE_HEIGHT). A
 * word cut so («Gda|ń|sk», «a|≥|b») stays one word on its line, and a
 * justified line opens no space inside it (pdfJustify.ts).
 */
export function fallbackRuns(text: string): TextRun[] {
  return text
    .split(FALLBACK_RUNS)
    .map((part, index): TextRun => {
      if (index % 2 === 0) return part;
      if (MATH_SIGNS.test(part)) {
        return {
          text: part,
          font: MATH_FAMILY,
          lineHeight: MATH_LINE_HEIGHT,
          lineHeightMode: "css",
        };
      }
      const font = LATIN_EXT.test(part) ? RALEWAY_EXT_FAMILY : SYMBOLS_FAMILY;
      return { text: part, font };
    })
    .filter((run) => typeof run !== "string" || run.length > 0);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * An inline of a text array, cut into runs (fallbackRuns) that keep its
 * properties: pdfmake drops the properties of an inline whose own `text`
 * is an array, so a bold word must not become one. Only the first run keeps
 * the `id`, a destination named once.
 */
function inlineRuns(inline: unknown): unknown[] {
  if (typeof inline === "string") {
    return FALLBACK.test(inline) ? fallbackRuns(inline) : [inline];
  }
  if (
    isPlainObject(inline) &&
    typeof inline.text === "string" &&
    FALLBACK.test(inline.text)
  ) {
    const { text, id, ...rest } = inline as { text: string; id?: unknown };
    return fallbackRuns(text).map((run, index) => ({
      ...(index === 0 && id !== undefined ? { id } : {}),
      ...rest,
      ...(typeof run === "string" ? { text: run } : run),
    }));
  }
  return [withFallbackFonts(inline, null)];
}

/**
 * The serialized definition with what Raleway cannot draw in the families
 * that draw it (fallbackRuns: latin-ext letters, signs): a node's `text`
 * string becomes runs, an inline of a text
 * array is cut into inlines (inlineRuns), and a bare string where a node
 * goes (an item of `content`, `stack`, a table row, a list) becomes a node
 * with runs. A heading's `tocText`, the text its index line prints
 * (pdfToc.ts), is cut as its `text` is. Strings under any other key
 * (styles, ids, links, metadata) stay as they are. What has nothing to
 * change is returned as it was.
 */
function withFallbackFonts(value: unknown, key: string | null): unknown {
  if (typeof value === "string") {
    if (!FALLBACK.test(value)) return value;
    if (key === "text" || key === "tocText") return fallbackRuns(value);
    return key === null ? { text: fallbackRuns(value) } : value;
  }
  if (Array.isArray(value)) {
    const items =
      key === "text" || key === "tocText"
        ? value.flatMap(inlineRuns)
        : value.map((item) => withFallbackFonts(item, null));
    return items.length === value.length &&
      items.every((item, index) => item === value[index])
      ? value
      : items;
  }
  if (!isPlainObject(value)) return value;
  let result: Record<string, unknown> | null = null;
  for (const [entryKey, item] of Object.entries(value)) {
    const routed = withFallbackFonts(item, entryKey);
    if (routed === item) continue;
    result ??= { ...value };
    result[entryKey] = routed;
  }
  return result ?? value;
}

/**
 * The definition with the fallback families routed as
 * serializePdfDefinition routes them, for a render in this process (the
 * tests that compare it with the render process's bytes).
 */
export function withPdfFontFallbacks<T>(definition: T): T {
  return withFallbackFonts(definition, "definition") as T;
}

function toSerial(value: unknown, path: string): unknown {
  if (value === null) return null;
  switch (typeof value) {
    case "string":
      // Every string pdfmake lays out crosses here, in every PDF.
      return pdfText(value);
    case "boolean":
      return value;
    case "number":
      if (!Number.isFinite(value)) {
        throw new TypeError(`PDF definition: ${path} is not a finite number`);
      }
      return value;
    case "function": {
      const spec = specs.get(value);
      if (!spec) {
        throw new TypeError(`PDF definition: ${path} is an untagged function`);
      }
      return { [PDF_FUNCTION_KEY]: toSerial(spec, `${path}()`) };
    }
    case "object":
      break;
    default:
      throw new TypeError(`PDF definition: ${path} is a ${typeof value}`);
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => {
      if (item === undefined) {
        throw new TypeError(`PDF definition: ${path}[${index}] is undefined`);
      }
      return toSerial(item, `${path}[${index}]`);
    });
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`PDF definition: ${path} is not plain data`);
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === PDF_FUNCTION_KEY) {
      throw new TypeError(`PDF definition: ${path} uses a reserved key`);
    }
    // JSON leaves an undefined property out, as pdfmake reads it.
    if (item === undefined) continue;
    Object.defineProperty(result, key, {
      value:
        key === "source" &&
        typeof item === "string" &&
        path.endsWith(`.${PDF_FORMULA_KEY}`)
          ? item
          : toSerial(item, `${path}.${key}`),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}

/**
 * The definition as JSON for the render process. Call it before pdfmake
 * sees the definition: pdfmake writes into the nodes it lays out.
 */
export function serializePdfDefinition(
  definition: TDocumentDefinitions,
): string {
  return JSON.stringify(
    withFallbackFonts(toSerial(definition, "definition"), "definition"),
  );
}

/**
 * The render process's copy of `materialize` and its reviver, as CommonJS
 * source (pdfRender.ts embeds it). Kept in step with the functions above:
 * export.test.ts ("render process") renders the same definition here and
 * there and compares the bytes. The reviver hands each outline placeholder
 * to `drawOutline` and each formula placeholder to `drawFormula`
 * (pdfRender.ts), which answer the node to draw; JSON.parse
 * revives the innermost values first, so a placeholder in a page's
 * background is drawn before the background's function is made.
 */
export const PDF_FUNCTIONS_SCRIPT = `
const PDF_FUNCTION_KEY = ${JSON.stringify(PDF_FUNCTION_KEY)};
const PDF_OUTLINE_KEY = ${JSON.stringify(PDF_OUTLINE_KEY)};
const PDF_FORMULA_KEY = ${JSON.stringify(PDF_FORMULA_KEY)};
const PAGE_NUMBER_MARK = String.fromCharCode(${PAGE_NUMBER_MARK.charCodeAt(0)});
const PAGE_TOTAL_MARK = String.fromCharCode(${PAGE_TOTAL_MARK.charCodeAt(0)});
const FRAMED_HEADING_STYLES = ${JSON.stringify(FRAMED_HEADING_STYLES)};
function fillPageNumbers(node, page, total) {
  if (Array.isArray(node)) {
    for (const item of node) fillPageNumbers(item, page, total);
    return;
  }
  if (!node || typeof node !== "object") return;
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (key === "text" && value === PAGE_NUMBER_MARK) node[key] = String(page);
    else if (key === "text" && value === PAGE_TOTAL_MARK) node[key] = String(total);
    else fillPageNumbers(value, page, total);
  }
}
function materialize(spec) {
  switch (spec.kind) {
    case "constant":
      return () => spec.value;
    case "byIndex":
      return (index) => spec.values[index] ?? spec.fallback;
    case "page":
      return (page, total) => {
        const template = spec.coverFirst && page === 1 ? spec.cover : spec.page;
        if (template === null) return null;
        const node = structuredClone(template);
        fillPageNumbers(node, page - spec.firstPage, total - spec.firstPage);
        return node;
      };
    case "keepHeadingWithNext":
      return (node, queries) =>
        node.headlineLevel !== undefined &&
        queries
          .getFollowingNodesOnPage()
          .every((next) => FRAMED_HEADING_STYLES.includes(next.style));
  }
  throw new Error("unknown PDF function");
}
function parseDefinition(json, drawOutline, drawFormula) {
  return JSON.parse(json, (key, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }
    if (Object.prototype.hasOwnProperty.call(value, PDF_FUNCTION_KEY)) {
      return materialize(value[PDF_FUNCTION_KEY]);
    }
    if (Object.prototype.hasOwnProperty.call(value, PDF_OUTLINE_KEY)) {
      if (typeof drawOutline !== "function") throw new Error("no outline font");
      return drawOutline(value[PDF_OUTLINE_KEY]);
    }
    if (Object.prototype.hasOwnProperty.call(value, PDF_FORMULA_KEY)) {
      if (typeof drawFormula !== "function") throw new Error("no formula drawer");
      // The keys content.ts set beside the placeholder (a page tag, a page
      // break, a table cell's margin and type) override the drawn node's,
      // as they did when the app drew it (drawPdfFormulas, the same).
      const { [PDF_FORMULA_KEY]: spec, ...beside } = value;
      return Object.assign({}, drawFormula(spec), beside);
    }
    return value;
  });
}
`;
