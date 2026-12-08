import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import JSZip from "jszip";
import { beforeAll, describe, expect, it } from "vitest";
import type { Block } from "../../../shared/types/content";
import { blocksToPdf, LinkRegistry } from "./content";
import { buildDocumentDocx } from "./docxWriter";
import { formulaToDocx } from "./formulaDocx";
import {
  drawFormulaSvg,
  formulaPdfNode,
  mathjaxConverter,
  PDF_FORMULA_KEY,
} from "./formulaSvg";
import {
  PDF_FONT_FILES,
  pdfmake,
  registerPdfFonts,
  type RalewayFile,
} from "./pdfmake";
import { renderPdf, renderPdfBatch } from "./pdfRender";
import { PDF_FUNCTIONS_SCRIPT, serializePdfDefinition } from "./pdfSerial";
import { drawPdfFormulas, testFormulaConverter } from "../../testing/formulas";
import { RENDER_TEST_LIMITS, renderTestTimeout } from "../../testing/pdfRender";

const FONTS_DIR = resolve(__dirname, "../../assets/fonts");

const fonts = Object.fromEntries(
  PDF_FONT_FILES.map((name) => [name, readFileSync(resolve(FONTS_DIR, name))]),
) as Record<RalewayFile, Buffer>;

beforeAll(() => {
  registerPdfFonts(fonts);
});

const B = String.fromCharCode(92);

const blocks: Block[] = [
  {
    id: "form1",
    type: "formula",
    text: "IFBAP_{c,t} = \\left[0{,}4 \\cdot \\frac{FBA_{c,t}}{PIB_{c,t}}\\right] \\times 100",
    marks: [],
  },
  {
    id: "para1",
    type: "paragraph",
    text: "Donde FBA_{c,t} es la financiación basal.",
    marks: [{ type: "formula", from: 6, to: 15 }],
  },
  { id: "form2", type: "formula", text: "\\frac{1}{", marks: [] },
];

describe("formulas in the PDF", () => {
  it("draws a displayed formula as SVG, sized in points", () => {
    const convert = testFormulaConverter();
    const drawn = drawFormulaSvg(`${B}frac{a}{b}`, convert);
    expect(drawn?.svg).toMatch(/^<svg[\s>]/);
    expect(drawn?.svg).not.toContain("currentColor");
    expect(drawn!.width).toBeGreaterThan(0);
    expect(drawFormulaSvg(`${B}frac{1}{`, convert)).toBeNull();
    // A converter that throws draws nothing either.
    expect(
      drawFormulaSvg("x", () => {
        throw new Error("no");
      }),
    ).toBeNull();
  });

  // The configurations load by path: as imports in the app, the build
  // dropped them and an AMS macro drew as an error, printed as text.
  it("draws the AMS macros and refuses an undefined one", () => {
    const convert = testFormulaConverter();
    for (const source of [
      `${B}dfrac{a}{b}`,
      `${B}begin{aligned} a&=b ${B}${B} c&=d ${B}end{aligned}`,
      `f(x) = ${B}begin{cases} 1 & x > 0 ${B}${B} 0 & ${B}text{si no} ${B}end{cases}`,
    ]) {
      expect(drawFormulaSvg(source, convert), source).not.toBeNull();
    }
    // An unknown macro is an error: the formula prints as text.
    expect(drawFormulaSvg(`${B}foo{x}`, convert)).toBeNull();
  });

  it("loads MathJax only through the converter's loader", () => {
    const asked: string[] = [];
    expect(() =>
      mathjaxConverter((file) => {
        asked.push(file);
        throw new Error("missing");
      }),
    ).toThrow("missing");
    expect(asked).toEqual(["mathjax.js"]);
  });

  it("leaves placeholders for the render process, the broken one too", () => {
    const content = blocksToPdf(blocks, { links: new LinkRegistry() });
    const json = JSON.stringify(content);
    // Never drawn here: the app does not load MathJax (formulaSvg.ts).
    expect(json).not.toContain("<svg");
    expect(json.split(PDF_FORMULA_KEY)).toHaveLength(3);
    // The formula in the sentence: its subscript lowered.
    expect(json).toContain('{"text":"c,t","italics":true,"sub":true}');
    // An empty source gets no placeholder: it prints as text.
    const empty = blocksToPdf(
      [{ id: "e", type: "formula", text: " ", marks: [] }],
      { links: new LinkRegistry() },
    );
    expect(JSON.stringify(empty)).not.toContain(PDF_FORMULA_KEY);
  });

  it("draws a placeholder, or prints its fallback when it cannot", () => {
    const fallback = { text: "1/", style: "paragraph" };
    const spec = { source: "x", maxWidth: 10, faded: true, fallback };
    expect(formulaPdfNode(spec, null)).toBe(fallback);
    expect(
      formulaPdfNode(spec, { svg: "<svg/>", width: 40, height: 12 }),
    ).toEqual({
      svg: "<svg/>",
      width: 10,
      alignment: "center",
      margin: [0, 6, 0, 10],
      opacity: 0.35,
    });
  });

  it("crosses a formula's source as typed", () => {
    const source = `a${String.fromCharCode(0x2011)}b ${String.fromCharCode(0xfb01)}`;
    const json = serializePdfDefinition({
      content: [
        {
          [PDF_FORMULA_KEY]: {
            source,
            maxWidth: 100,
            faded: false,
            fallback: { text: source },
          },
        },
      ],
    } as never);
    const spec = JSON.parse(json).content[0][PDF_FORMULA_KEY];
    expect(spec.source).toBe(source);
    // What prints as text still goes through pdfText.
    expect(spec.fallback.text).toBe("a-b fi");
  });

  it("hands each placeholder to the render process's drawer", () => {
    const parseDefinition = new Function(
      `${PDF_FUNCTIONS_SCRIPT}
return parseDefinition;`,
    )() as (
      json: string,
      drawOutline: unknown,
      drawFormula?: (spec: { source: string }) => unknown,
    ) => { content: unknown[] };
    const json = serializePdfDefinition({
      content: blocksToPdf(blocks, { links: new LinkRegistry() }),
    });
    const asked: string[] = [];
    const parsed = parseDefinition(json, null, (spec) => {
      asked.push(spec.source);
      return { text: "drawn" };
    });
    expect(asked).toEqual([blocks[0]!.text, blocks[2]!.text]);
    expect(JSON.stringify(parsed.content)).not.toContain(PDF_FORMULA_KEY);
    // Without a drawer the definition is refused, never printed without them.
    expect(() => parseDefinition(json, null)).toThrow("no formula drawer");
  });

  it(
    "draws them in the render process as they are drawn here",
    async () => {
      const definition = () => ({
        content: blocksToPdf(blocks, { links: new LinkRegistry() }),
        defaultStyle: { font: "Raleway" },
      });
      // The formula drawn, the broken one as text.
      const drawn = drawPdfFormulas(definition());
      expect(JSON.stringify(drawn).match(/"svg":"<svg/g)).toHaveLength(1);
      const here = await pdfmake.createPdf(drawn).getBuffer();
      const { pdf: there } = await renderPdf(
        definition(),
        fonts,
        RENDER_TEST_LIMITS,
      );
      expect(there.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      const stable = (pdf: Buffer) =>
        pdf
          .toString("latin1")
          .replace(/\(D:\d{14}Z\)/g, "(D:)")
          .replace(/\/ID \[<[0-9a-f]+> <[0-9a-f]+>\]/gi, "/ID []");
      expect(stable(there)).toBe(stable(here));
    },
    renderTestTimeout(),
  );

  // A formula on a new page, and formulas in a table's cells: what the text
  // sets beside the placeholder (page break, page tag, the cell's margin)
  // reaches the drawn node, as it did when the app drew it.
  const inCell = (id: string, text: string, type: Block["type"], row = 0) =>
    ({
      id,
      type,
      text,
      marks: [],
      cell: { table: "t1", row: `row${row}`, cell: `cell${row}` },
    }) as Block;
  const placed: Block[] = [
    { id: "p0", type: "paragraph", text: "Antes.", marks: [] },
    {
      id: "f1",
      type: "formula",
      text: `${B}frac{a}{b}`,
      marks: [],
      pageBreak: true,
    },
    inCell("fc", `${B}dfrac{x}{y}`, "formula"),
    inCell("pc", "Debajo.", "paragraph"),
    inCell("fb", `${B}frac{1}{`, "formula", 1),
  ];
  const nodesOf = (content: unknown) => {
    const found = new Map<string, Record<string, unknown>>();
    const visit = (node: unknown) => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== "object") return;
      const record = node as Record<string, unknown>;
      const tag = record.pageTag as { b?: string } | undefined;
      if (tag?.b) found.set(tag.b, record);
      Object.values(record).forEach(visit);
    };
    visit(content);
    return found;
  };

  it("keeps what the text sets beside a placeholder", () => {
    const parseDefinition = new Function(
      `${PDF_FUNCTIONS_SCRIPT}
return parseDefinition;`,
    )() as (
      json: string,
      drawOutline: unknown,
      drawFormula: (spec: never) => unknown,
    ) => { content: unknown };
    const definition = () => ({
      content: blocksToPdf(placed, {
        links: new LinkRegistry(),
        pageTags: new Set<string>(),
      }),
    });
    const there = parseDefinition(
      serializePdfDefinition(definition()),
      null,
      (spec: Parameters<typeof formulaPdfNode>[0]) =>
        formulaPdfNode(
          spec,
          drawFormulaSvg(spec.source, testFormulaConverter()),
        ),
    );
    const here = drawPdfFormulas(definition());
    expect(JSON.stringify(there.content)).toBe(JSON.stringify(here.content));
    const nodes = nodesOf(there.content);
    expect(nodes.get("f1")).toMatchObject({
      svg: expect.stringMatching(/^<svg/),
      pageBreak: "before",
      margin: [0, 6, 0, 10],
    });
    expect(nodes.get("f1")?.id).toBeUndefined();
    // In a cell: close to the block below it, the last one flush.
    expect(nodes.get("fc")).toMatchObject({
      svg: expect.stringMatching(/^<svg/),
      margin: [0, 0, 0, 4],
      pageTag: { b: "fc", cell: 1 },
    });
    // One that cannot be drawn prints as text, with the cell's id.
    expect(nodes.get("fb")).toMatchObject({
      text: expect.anything(),
      margin: [0, 0, 0, 0],
      id: "pgtag-fb",
    });
  });

  it(
    "lays them out in the render process where the text places them",
    async () => {
      const definition = (pageTags: boolean) => ({
        content: blocksToPdf(placed, {
          links: new LinkRegistry(),
          ...(pageTags ? { pageTags: new Set<string>() } : {}),
        }),
        defaultStyle: { font: "Raleway" },
      });
      const here = await pdfmake
        .createPdf(drawPdfFormulas(definition(false)))
        .getBuffer();
      const [{ pdf: there }, tagged] = await Promise.all([
        renderPdf(definition(false), fonts, RENDER_TEST_LIMITS),
        renderPdfBatch([definition(true)], fonts, RENDER_TEST_LIMITS, {
          pages: true,
        }),
      ]);
      const stable = (pdf: Buffer) =>
        pdf
          .toString("latin1")
          .replace(/\(D:\d{14}Z\)/g, "(D:)")
          .replace(/\/ID \[<[0-9a-f]+> <[0-9a-f]+>\]/gi, "/ID []");
      expect(stable(there)).toBe(stable(here));
      expect(stable(tagged.pdfs[0]!)).toBe(stable(there));
      const raw = tagged.pages![0]!;
      expect(raw.total).toBe(2);
      const pageOf = (id: string) =>
        raw.tags.find(([block]) => block === id)?.[1];
      // The formula opens the second page; the cells follow it there. A
      // drawn formula in a cell is tagged but has no id, so its page is not
      // read (readPageTags), as when the app drew it.
      expect(pageOf("p0")).toBe(1);
      expect(pageOf("f1")).toBe(2);
      expect(pageOf("fc")).toBeNull();
      expect(pageOf("fb")).toBe(2);
    },
    renderTestTimeout(),
  );
});

describe("formulas in Word", () => {
  it("writes formulas as native Word equations", async () => {
    expect(formulaToDocx("\\frac{1}{", true)).toBeNull();
    const buffer = await buildDocumentDocx({
      title: "Resolución",
      assemblyLabel: "80.ª AGO",
      pageCount: "{page} de {total}",
      blocks,
    });
    const zip = await JSZip.loadAsync(buffer);
    const xml = await zip.file("word/document.xml")!.async("string");
    expect(xml.match(/<m:oMath>/g)).toHaveLength(2);
    expect(xml).toContain("<m:f>");
    expect(xml).toContain("<m:sSub>");
    expect(xml).toContain("<m:d>");
    // The one that does not parse is still there, as text.
    expect(xml).toContain("1/");
  });
});
