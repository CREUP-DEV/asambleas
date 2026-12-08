// Formulas drawn in the test's own process, as the render process draws them
// (pdfRender.ts, drawFormula): for the tests that lay a definition out with
// pdfmake here. Kept out of server/utils so that Nitro never scans it.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import {
  drawFormulaSvg,
  formulaPdfNode,
  mathjaxConverter,
  PDF_FORMULA_KEY,
  type FormulaConverter,
  type FormulaSpec,
} from "../utils/export/formulaSvg";

let converter: FormulaConverter | null = null;

/** MathJax loaded by path, as the render process loads it. */
export function testFormulaConverter(): FormulaConverter {
  if (converter) return converter;
  const require = createRequire(import.meta.url);
  const dir = dirname(require.resolve("mathjax-full/js/mathjax.js"));
  converter = mathjaxConverter((file) => require(join(dir, file)));
  return converter;
}

/** `value` with every formula placeholder drawn (a copy; the input stays). */
export function drawPdfFormulas<T>(value: T): T {
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    if (!node || typeof node !== "object") return node;
    const record = node as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(record, PDF_FORMULA_KEY)) {
      // The keys beside the placeholder override the drawn node's, as in
      // the render process's reviver (pdfSerial.ts, parseDefinition).
      const { [PDF_FORMULA_KEY]: spec, ...beside } = record as Record<
        string,
        unknown
      > & { [PDF_FORMULA_KEY]: FormulaSpec };
      const drawn = formulaPdfNode(
        visit(spec) as FormulaSpec,
        drawFormulaSvg(spec.source, testFormulaConverter()),
      );
      return Object.assign({}, drawn, visit(beside));
    }
    if (Object.getPrototypeOf(record) !== Object.prototype) return node;
    return Object.fromEntries(
      Object.entries(record).map(([key, item]) => [key, visit(item)]),
    );
  };
  return visit(value) as T;
}
