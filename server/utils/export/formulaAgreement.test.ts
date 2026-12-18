import { beforeAll, describe, expect, it } from "vitest";
import {
  FORMULA_MAX_LENGTH,
  loadFormulaEngine,
  renderFormula,
} from "../../../shared/utils/content/formula";
import { drawPdfFormulas } from "../../testing/formulas";
import { blocksToPdf, LinkRegistry } from "./content";
import { formulaToDocx } from "./formulaDocx";

/**
 * The three renderers agree on which formulas they draw (ARQ-33): the
 * screen's MathML (renderFormula), the Word equation (formulaToDocx, both
 * through temmlMarkup) and the PDF's SVG (MathJax in the render process,
 * drawn here as there). What one shows as its source, the others print as
 * text.
 */

beforeAll(async () => {
  await loadFormulaEngine();
});

const B = String.fromCharCode(92);

const CORPUS: { name: string; source: string; drawn: boolean }[] = [
  { name: "a fraction", source: `${B}frac{a}{b}`, drawn: true },
  { name: "scripts", source: "x^2 + y_1", drawn: true },
  {
    name: "an untrusted \\href",
    source: `${B}href{https://example.com}{x}`,
    drawn: false,
  },
  { name: "an unknown macro", source: `${B}unknownmacro{x}`, drawn: false },
  {
    name: "a source that does not parse",
    source: `${B}frac{1}{`,
    drawn: false,
  },
  {
    name: "a source too long",
    source: `${"x+".repeat(FORMULA_MAX_LENGTH / 2)}x`,
    drawn: false,
  },
];

function drawnOnScreen(source: string): boolean {
  return renderFormula(source, true).includes("<math");
}

function drawnInWord(source: string): boolean {
  return formulaToDocx(source, true) !== null;
}

function drawnInPdf(source: string): boolean {
  const content = blocksToPdf(
    [{ id: "f", type: "formula", text: source, marks: [] }],
    { links: new LinkRegistry() },
  );
  return JSON.stringify(drawPdfFormulas(content)).includes('"svg"');
}

describe("formulas drawn alike on screen, in Word and in the PDF", () => {
  for (const { name, source, drawn } of CORPUS) {
    it(`${drawn ? "draws" : "prints as text"} ${name}`, () => {
      expect({
        screen: drawnOnScreen(source),
        word: drawnInWord(source),
        pdf: drawnInPdf(source),
      }).toEqual({ screen: drawn, word: drawn, pdf: drawn });
    });
  }
});
