import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { create as createFont } from "fontkit";
import type {
  Content,
  ContentText,
  TDocumentDefinitions,
} from "pdfmake/interfaces";
import { beforeAll, describe, expect, it } from "vitest";
import {
  MATH_FILES,
  PDF_FONT_FILES,
  RALEWAY_EXT_FILES,
  RALEWAY_FILES,
  SYMBOLS_FILES,
  pdfmake,
  registerPdfFonts,
  type PdfFontFile,
} from "./pdfmake";
import {
  LATIN_EXT,
  MATH_FAMILY,
  MATH_LINE_HEIGHT,
  MATH_SIGNS,
  PDF_FUNCTIONS_SCRIPT,
  RALEWAY_EXT_FAMILY,
  SYMBOLS,
  SYMBOLS_FAMILY,
  expandLigatures,
  pdfFunction,
  pdfText,
  serializePdfDefinition,
  type PdfFunctionSpec,
} from "./pdfSerial";

const FONTS_DIR = resolve(__dirname, "../../assets/fonts");

const readFonts = () =>
  Object.fromEntries(
    PDF_FONT_FILES.map((name) => [
      name,
      readFileSync(resolve(FONTS_DIR, name)),
    ]),
  ) as Record<PdfFontFile, Buffer>;

/** The code points a bundled font draws (fontkit). */
function characterSet(name: PdfFontFile): Set<number> {
  const font = createFont(readFileSync(resolve(FONTS_DIR, name))) as {
    characterSet?: number[];
  };
  return new Set(font.characterSet ?? []);
}

type KeepHeading = (
  node: { headlineLevel?: unknown },
  queries: { getFollowingNodesOnPage(): { style?: unknown }[] },
) => boolean;

/** The render process's copy of `materialize` (pdfRender.ts runs it). */
const scriptMaterialize = new Function(
  `${PDF_FUNCTIONS_SCRIPT}\nreturn materialize;`,
)() as (spec: PdfFunctionSpec) => KeepHeading;

describe("expandLigatures", () => {
  it("spells the ligature characters out in their letters", () => {
    expect(expandLigatures("Ratiﬁcar los ﬁnes")).toBe("Ratificar los fines");
    expect(expandLigatures("ﬀ ﬁ ﬂ ﬃ ﬄ ﬅ ﬆ")).toBe("ff fi fl ffi ffl st st");
  });

  it("leaves every other compatibility character as it is", () => {
    const text = "1.ª y 2.º · m² · ½ · «Gwosć» — “x”";
    expect(expandLigatures(text)).toBe(text);
  });

  it("is applied to every string of a serialized definition", () => {
    const json = serializePdfDefinition({
      content: [{ text: ["Los ﬁnes", { text: "ﬂuir", bold: true }] }],
      info: { title: "Deﬁnición" },
    });
    expect(json).not.toMatch(/[ﬀ-ﬆ]/);
    expect(json).toContain("Los fines");
    expect(json).toContain("fluir");
    expect(json).toContain("Definición");
  });

  it("covers characters the embedded Raleway has no glyph for", () => {
    for (const name of Object.values(RALEWAY_FILES)) {
      const font = createFont(readFileSync(resolve(FONTS_DIR, name)));
      const hasGlyph = (font as { hasGlyphForCodePoint?: unknown })
        .hasGlyphForCodePoint;
      expect(typeof hasGlyph).toBe("function");
      if (typeof hasGlyph !== "function") continue;
      const covers = (codePoint: number): boolean =>
        Boolean(hasGlyph.call(font, codePoint));
      expect(covers(0xfb01)).toBe(false);
      for (const letter of "filst") {
        expect(covers(letter.codePointAt(0)!)).toBe(true);
      }
    }
  });
});

describe("the latin-ext cut of Raleway", () => {
  const routed = (codePoint: number) =>
    LATIN_EXT.test(String.fromCodePoint(codePoint));

  it("draws exactly what the serializer sends it", () => {
    for (const style of Object.keys(
      RALEWAY_FILES,
    ) as (keyof typeof RALEWAY_FILES)[]) {
      const main = characterSet(RALEWAY_FILES[style]);
      const ext = characterSet(RALEWAY_EXT_FILES[style]);
      expect(main.size).toBeGreaterThan(200);
      for (const codePoint of ext) {
        if (!main.has(codePoint)) expect(routed(codePoint)).toBe(true);
      }
      for (const codePoint of main) expect(routed(codePoint)).toBe(false);
      // Letters of the assemblies' texts: each has a glyph in the font it
      // goes to (the signs Raleway lacks: "the sign font" below).
      for (const letter of "ćłőčšžŁĆŞğřŕ€ªº½«»ñçÑÇ–—…‘’“”·×") {
        const codePoint = letter.codePointAt(0)!;
        expect((routed(codePoint) ? ext : main).has(codePoint)).toBe(true);
      }
    }
  });

  it("spells the hyphens Raleway lacks as the hyphen-minus", () => {
    // The non-breaking one too, which then may wrap (accepted: pdfText).
    expect(pdfText("co\u2010presentador y 2026\u2011\ufb01n")).toBe(
      "co-presentador y 2026-fin",
    );
  });

  it("puts those letters in RalewayExt and leaves the rest alone", () => {
    const definition = JSON.parse(
      serializePdfDefinition({
        content: [
          { text: "Gwosć", style: "p" },
          {
            text: [
              "Los ",
              { text: "Łódź y Kraków", bold: true, id: "anchor" },
              "Lublin",
            ],
          },
          "Gdańsk",
          "Kraków",
          { table: { body: [["č"]] } },
          { text: "Sin cambios" },
        ],
        info: { title: "Łódź" },
      }),
    ) as { content: unknown[]; info: { title: string } };
    const ext = (text: string) => ({ text, font: RALEWAY_EXT_FAMILY });
    expect(definition.content).toEqual([
      { text: ["Gwos", ext("ć")], style: "p" },
      {
        // An inline keeps its properties in every run; the id goes once.
        text: [
          "Los ",
          { id: "anchor", bold: true, ...ext("Ł") },
          { bold: true, text: "ód" },
          { bold: true, ...ext("ź") },
          { bold: true, text: " y Kraków" },
          "Lublin",
        ],
      },
      // A bare string where a node goes becomes a node; ó is Latin-1.
      { text: ["Gda", ext("ń"), "sk"] },
      "Kraków",
      { table: { body: [[{ text: [ext("č")] }]] } },
      { text: "Sin cambios" },
    ]);
    expect(definition.info.title).toBe("Łódź");
  });

  it("cuts a heading's index line as it cuts the heading", () => {
    // tocText (content.ts) is what the index line prints (pdfToc.ts): a
    // string, or inlines that keep a formula's superscripts.
    const [heading, formula] = JSON.parse(
      serializePdfDefinition({
        content: [
          {
            text: "Anexo de Łódź",
            tocItem: "index",
            tocText: "Anexo de Łódź",
          } as ContentText,
          {
            text: "Gdańsk",
            tocItem: "index",
            tocText: [{ text: "Gdańsk " }, { text: "ł", sup: true }],
          } as ContentText,
        ],
      }),
    ).content as { text: unknown; tocText: unknown }[];
    const ext = (text: string) => ({ text, font: RALEWAY_EXT_FAMILY });
    const runs = ["Anexo de ", ext("Ł"), "ód", ext("ź")];
    expect(heading).toMatchObject({ text: runs, tocText: runs });
    expect(formula!.tocText).toEqual([
      { text: "Gda" },
      ext("ń"),
      { text: "sk " },
      { sup: true, ...ext("ł") },
    ]);
  });

  it("lays out a text that mixes both", async () => {
    registerPdfFonts(readFonts());
    const definition = JSON.parse(
      serializePdfDefinition({
        content: [{ text: "Gwosć y Łódź", bold: true }],
        defaultStyle: { font: "Raleway" },
      }),
    ) as TDocumentDefinitions;
    const pdf = await pdfmake.createPdf(definition).getBuffer();
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });
});

describe("the sign font", () => {
  const STYLES = Object.keys(RALEWAY_FILES) as (keyof typeof RALEWAY_FILES)[];
  const routed = (codePoint: number) =>
    SYMBOLS.test(String.fromCodePoint(codePoint));

  it("draws exactly the signs the serializer sends it", () => {
    for (const style of STYLES) {
      const main = characterSet(RALEWAY_FILES[style]);
      const ext = characterSet(RALEWAY_EXT_FILES[style]);
      const signs = characterSet(SYMBOLS_FILES[style]);
      for (let codePoint = 0x2000; codePoint <= 0x2bff; codePoint += 1) {
        const lacking =
          signs.has(codePoint) && !main.has(codePoint) && !ext.has(codePoint);
        // U+2010 and U+2011 are spelled as «-» before (pdfText).
        const expected =
          lacking && codePoint !== 0x2010 && codePoint !== 0x2011;
        expect([codePoint.toString(16), routed(codePoint)]).toEqual([
          codePoint.toString(16),
          expected,
        ]);
      }
      // Nothing in both fallbacks, nor anything Raleway draws.
      for (const codePoint of main) expect(routed(codePoint)).toBe(false);
      for (const codePoint of ext) expect(routed(codePoint)).toBe(false);
    }
    for (const sign of "≥≤→≠←↔‰№∞√") {
      expect(SYMBOLS.test(sign)).toBe(true);
      expect(LATIN_EXT.test(sign)).toBe(false);
    }
    // Raleway already draws these: they stay in it.
    for (const sign of "±×÷€ºª«»") {
      for (const style of STYLES) {
        expect(
          characterSet(RALEWAY_FILES[style]).has(sign.codePointAt(0)!),
        ).toBe(true);
      }
      expect(SYMBOLS.test(sign)).toBe(false);
    }
    // Liberation Sans has no ⇒: it goes to the mathematical sign font.
    expect(SYMBOLS.test("⇒")).toBe(false);
    expect(MATH_SIGNS.test("⇒")).toBe(true);
  });

  it("sends the mathematical sign font exactly the signs only it draws", () => {
    const mathRouted = (codePoint: number) =>
      MATH_SIGNS.test(String.fromCodePoint(codePoint));
    const regular = characterSet(MATH_FILES.normal);
    const bold = characterSet(MATH_FILES.bold);
    const others = PDF_FONT_FILES.filter(
      (file) => !Object.values(MATH_FILES).includes(file as never),
    ).map(characterSet);
    for (let codePoint = 0x2000; codePoint <= 0x2bff; codePoint += 1) {
      const onlyMath =
        regular.has(codePoint) &&
        bold.has(codePoint) &&
        others.every((set) => !set.has(codePoint));
      // Not the spaces (U+2003-200A) nor the combining arrow (U+20D7).
      const expected =
        onlyMath &&
        !(codePoint >= 0x2003 && codePoint <= 0x200a) &&
        codePoint !== 0x20d7;
      expect([codePoint.toString(16), mathRouted(codePoint)]).toEqual([
        codePoint.toString(16),
        expected,
      ]);
      // Never in two families.
      if (mathRouted(codePoint)) {
        expect(SYMBOLS.test(String.fromCodePoint(codePoint))).toBe(false);
      }
    }
    for (const sign of "⇒⇐⇔∀∃∈∧∨⊂") {
      expect(MATH_SIGNS.test(sign)).toBe(true);
    }
  });

  it("puts ⇒ in the mathematical sign font with a line it can stand in", () => {
    const definition = JSON.parse(
      serializePdfDefinition({
        content: [
          { text: "a ≥ b ⇒ c", style: "p" },
          { text: ["Si ", { text: "p⇒q", italics: true, id: "m" }] },
          "≥⇒",
        ],
      }),
    ) as { content: unknown[] };
    const math = (text: string) => ({
      text,
      font: MATH_FAMILY,
      lineHeight: MATH_LINE_HEIGHT,
      lineHeightMode: "css",
    });
    const sign = (text: string) => ({ text, font: SYMBOLS_FAMILY });
    expect(definition.content).toEqual([
      { text: ["a ", sign("≥"), " b ", math("⇒"), " c"], style: "p" },
      {
        text: [
          "Si ",
          { id: "m", italics: true, text: "p" },
          { italics: true, ...math("⇒") },
          { italics: true, text: "q" },
        ],
      },
      // Two families side by side: two runs.
      { text: [sign("≥"), math("⇒")] },
    ]);
  });

  it("keeps a line of ⇒ alone as high as one of text", async () => {
    registerPdfFonts(readFonts());
    const alone: ContentText = { text: "⇒" };
    const mixed: ContentText = { text: "Sí ⇒ no", lineHeight: 1.15 };
    const plain: ContentText = { text: "Sí y no", lineHeight: 1.15 };
    const after: ContentText = { text: "Después" };
    const definition = JSON.parse(
      serializePdfDefinition({
        defaultStyle: { font: "Raleway", fontSize: 11 },
        content: [alone, mixed, plain, after],
      }),
    ) as TDocumentDefinitions & { content: ContentText[] };
    await pdfmake.createPdf(definition).getBuffer();
    const top = (node: ContentText) =>
      (node as unknown as { positions: { top: number }[] }).positions[0]!.top;
    const [aloneNode, mixedNode, plainNode, afterNode] = definition.content;
    // MathJax_Main's own metrics would give it 0.06 em (0.66 pt).
    expect(top(mixedNode!) - top(aloneNode!)).toBeCloseTo(
      11 * MATH_LINE_HEIGHT,
      1,
    );
    // Mixed with Raleway, the line keeps Raleway's height.
    expect(top(plainNode!) - top(mixedNode!)).toBeCloseTo(
      top(afterNode!) - top(plainNode!),
      3,
    );
  });

  it("puts the signs in LiberationSans, next to the latin-ext letters", () => {
    const definition = JSON.parse(
      serializePdfDefinition({
        content: [
          { text: "n≥3 en Łódź", style: "p" },
          { text: ["Si ", { text: "x ≤ 5 → sí", bold: true, id: "a" }] },
          "Sin cambios",
        ],
      }),
    ) as { content: unknown[] };
    const sign = (text: string) => ({ text, font: SYMBOLS_FAMILY });
    const ext = (text: string) => ({ text, font: RALEWAY_EXT_FAMILY });
    expect(definition.content).toEqual([
      { text: ["n", sign("≥"), "3 en ", ext("Ł"), "ód", ext("ź")], style: "p" },
      {
        text: [
          "Si ",
          { id: "a", bold: true, text: "x " },
          { bold: true, ...sign("≤") },
          { bold: true, text: " 5 " },
          { bold: true, ...sign("→") },
          { bold: true, text: " sí" },
        ],
      },
      "Sin cambios",
    ]);
  });

  it("prints every run of a text with signs with real glyphs", async () => {
    type Run = {
      text: string;
      font?: string;
      bold?: boolean;
      italics?: boolean;
    };
    type TextNode = {
      text: string | (string | Run)[];
      bold?: boolean;
      italics?: boolean;
    };
    const sample =
      "Quórum ≥ 2/3 y ≤ 50 %: a → b, x ≠ y, ← ↔, 1 ‰, № 3, √2, ∞, " +
      "±5 × 2 ÷ 4, 10 €, 1.º y 2.ª, «Gwosć», p ⇒ q ⇔ r, ∀x ∈ A";
    const definition = JSON.parse(
      serializePdfDefinition({
        defaultStyle: { font: "Raleway" },
        content: [
          { text: sample },
          { text: sample, bold: true },
          { text: sample, italics: true },
          { text: sample, bold: true, italics: true },
          { text: ["Si ", { text: "x ≥ 5", bold: true }] },
        ],
      }),
    ) as TDocumentDefinitions & { content: TextNode[] };

    const families: Record<string, Record<string, PdfFontFile>> = {
      Raleway: RALEWAY_FILES,
      [RALEWAY_EXT_FAMILY]: RALEWAY_EXT_FILES,
      [SYMBOLS_FAMILY]: SYMBOLS_FILES,
      [MATH_FAMILY]: MATH_FILES,
    };
    const layouts = new Map<PdfFontFile, (text: string) => number[]>();
    const glyphIds = (file: PdfFontFile, text: string): number[] => {
      let layout = layouts.get(file);
      if (!layout) {
        const font = createFont(
          readFileSync(resolve(FONTS_DIR, file)),
        ) as unknown as {
          layout(text: string): { glyphs: { id: number }[] };
        };
        layout = (value) => font.layout(value).glyphs.map((glyph) => glyph.id);
        layouts.set(file, layout);
      }
      return layout(text);
    };
    let signRuns = 0;
    let mathRuns = 0;
    for (const node of definition.content) {
      const runs = typeof node.text === "string" ? [node.text] : node.text;
      for (const item of runs) {
        const run: Run = typeof item === "string" ? { text: item } : item;
        const bold = run.bold ?? node.bold ?? false;
        const italics = run.italics ?? node.italics ?? false;
        const style = bold
          ? italics
            ? "bolditalics"
            : "bold"
          : italics
            ? "italics"
            : "normal";
        const file = families[run.font ?? "Raleway"]![style]!;
        if (run.font === SYMBOLS_FAMILY) signRuns += 1;
        if (run.font === MATH_FAMILY) mathRuns += 1;
        // Glyph 0 is .notdef, the box.
        expect([run.text, glyphIds(file, run.text).includes(0)]).toEqual([
          run.text,
          false,
        ]);
      }
    }
    expect(signRuns).toBeGreaterThan(4 * 5);
    // ⇒, ⇔, ∀ and ∈ in each of the four styles.
    expect(mathRuns).toBe(4 * 4);

    registerPdfFonts(readFonts());
    const pdf = await pdfmake.createPdf(definition).getBuffer();
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(pdf.toString("latin1")).toMatch(
      /\/BaseFont \/[A-Z]{6}\+LiberationSans/,
    );
  });
});

describe("keepHeadingWithNext", () => {
  const spec: PdfFunctionSpec = { kind: "keepHeadingWithNext" };
  const copies: [string, KeepHeading][] = [
    ["here", pdfFunction<KeepHeading>(spec)],
    ["in the render process", scriptMaterialize(spec)],
  ];
  const following = (nodes: { style?: unknown }[]) => ({
    getFollowingNodesOnPage: () => nodes,
  });

  it.each(copies)("moves a heading last on its page (%s)", (_, keep) => {
    expect(keep({ headlineLevel: 2 }, following([]))).toBe(true);
    // A framed heading's own cell follows it.
    expect(
      keep({ headlineLevel: 1 }, following([{ style: "barHeading" }])),
    ).toBe(true);
    expect(
      keep({ headlineLevel: 3 }, following([{ style: "boxHeading" }])),
    ).toBe(true);
  });

  it.each(copies)("leaves a heading with text after it (%s)", (_, keep) => {
    expect(
      keep({ headlineLevel: 1 }, following([{ style: "barHeading" }, {}])),
    ).toBe(false);
    expect(keep({ headlineLevel: 2 }, following([{}]))).toBe(false);
    expect(keep({}, following([]))).toBe(false);
  });
});

describe("a framed heading at the foot of a page", () => {
  beforeAll(() => {
    registerPdfFonts(readFonts());
  });

  /**
   * A 200 pt high page whose filler leaves room for the bar heading but not
   * for the paragraph after it. Answers the pages of the heading's text and
   * of the paragraph once laid out.
   */
  async function layOut(keep: boolean): Promise<[number, number]> {
    const cell: ContentText = { text: "Artículo 1", style: "barHeading" };
    const paragraph: ContentText = {
      text: "Texto del artículo.",
      margin: [0, 30, 0, 0],
    };
    const definition: TDocumentDefinitions = {
      pageSize: { width: 300, height: 200 },
      pageMargins: 20,
      defaultStyle: { font: "Raleway" },
      styles: { barHeading: { fontSize: 15, bold: true, lineHeight: 1 } },
      content: [
        { canvas: [{ type: "rect", x: 0, y: 0, w: 10, h: 125 }] },
        {
          table: { widths: ["*"], body: [[cell]] },
          headlineLevel: 1,
        } as Content,
        paragraph,
      ],
      ...(keep
        ? {
            pageBreakBefore: pdfFunction<
              NonNullable<TDocumentDefinitions["pageBreakBefore"]>
            >({ kind: "keepHeadingWithNext" }),
          }
        : {}),
    };
    await pdfmake.createPdf(definition).getBuffer();
    const pageOf = (node: object) =>
      (node as { positions: { pageNumber: number }[] }).positions[0]!
        .pageNumber;
    return [pageOf(cell), pageOf(paragraph)];
  }

  it("moves to the next page with the text it heads", async () => {
    // Without the rule the bar is left alone at the foot of page 1.
    expect(await layOut(false)).toEqual([1, 2]);
    expect(await layOut(true)).toEqual([2, 2]);
  });
});
