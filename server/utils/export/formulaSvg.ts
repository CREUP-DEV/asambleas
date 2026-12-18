import type { Content } from "pdfmake/interfaces";

/**
 * A displayed formula for the PDF (user's decision of 2026-11-20): its
 * LaTeX source drawn by MathJax as SVG paths, which pdfmake lays out like
 * the band down the page's edge.
 *
 * MathJax (some 7 MB of heap, more with its document and the drawn
 * formulas) would stay in the app for the whole session after its first
 * export, so the app does not load it: formulaNode (content.ts) leaves a
 * placeholder (`PDF_FORMULA_KEY`) with the source and the text to print
 * when it cannot be drawn, and the render process, which loads MathJax with
 * the first placeholder it meets, draws it while it reads the definition
 * (pdfSerial.ts, parseDefinition; pdfRender.ts, drawFormula). The tests draw
 * them in their own process with the same functions
 * (server/testing/formulas.ts).
 *
 * Only the base and AMS macros: no \href, \class or HTML. A source that
 * does not parse has no SVG and prints as text instead (the placeholder's
 * `fallback`); one empty or too long gets no placeholder at all.
 *
 * The three functions travel to the render process as source (pdfRender.ts
 * embeds them with toString), so each is self-contained: no imports, no
 * names from this module, no named inner functions (not even an arrow
 * function kept in a const: a build that keeps names wraps it in a helper
 * the render process does not have).
 */

/** The key the definition writes a placeholder's spec under. */
export const PDF_FORMULA_KEY = "$pdfFormula";

/** What a placeholder stands for. */
export interface FormulaSpec {
  /** The LaTeX source, as typed. */
  source: string;
  /** The widest it may be drawn, in points (the text's width). */
  maxWidth: number;
  /** Faded: an amendment removes it. */
  faded: boolean;
  /** What prints when the source cannot be drawn. */
  fallback: Content;
}

/** MathJax's SVG of a displayed formula; throws when MathJax fails. */
export type FormulaConverter = (source: string) => string;

export interface FormulaSvg {
  svg: string;
  /** Its size in points. */
  width: number;
  height: number;
}

/**
 * A converter on MathJax's modules, which `load` answers by their path
 * under mathjax-full/js. The TeX configurations are loaded by path too: as
 * imports in the app, the build dropped them (side effects only), and an
 * AMS macro (\dfrac, aligned) then drew as an error. Without noundefined,
 * an unknown macro is an error, and the formula prints as text (and
 * drawFormulaSvg refuses noundefined's red output, should it be loaded).
 */
export function mathjaxConverter(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  load: (path: string) => any,
): FormulaConverter {
  const { mathjax } = load("mathjax.js");
  const { TeX } = load("input/tex.js");
  const { SVG } = load("output/svg.js");
  const { liteAdaptor } = load("adaptors/liteAdaptor.js");
  const { RegisterHTMLHandler } = load("handlers/html.js");
  load("input/tex/base/BaseConfiguration.js");
  load("input/tex/ams/AmsConfiguration.js");
  const adaptor = liteAdaptor();
  RegisterHTMLHandler(adaptor);
  const document = mathjax.document("", {
    InputJax: new TeX({ packages: ["base", "ams"] }),
    OutputJax: new SVG({ fontCache: "none" }),
  });
  return (source: string) =>
    adaptor.innerHTML(document.convert(source, { display: true }));
}

/**
 * The SVG of a displayed formula and its size in points (MathJax measures in
 * ex, 4.9 pt each at the text's 11 pt), or null when MathJax cannot draw it.
 */
export function drawFormulaSvg(
  source: string,
  convert: FormulaConverter,
): FormulaSvg | null {
  try {
    const svg = convert(source);
    const [width, height] = [/ width="([^"]+)"/, / height="([^"]+)"/].map(
      (attribute) => {
        const match = /^([\d.]+)ex$/.exec(attribute.exec(svg)?.[1] ?? "");
        return match ? Number(match[1]) * 4.9 : null;
      },
    );
    // An error (merror), or an unknown macro that noundefined, were it
    // loaded, would paint in red: the formula prints as text, as on screen
    // and in Word (temmlMarkup).
    if (
      svg.includes('data-mml-node="merror"') ||
      / (?:fill|stroke)="red"/.test(svg) ||
      !width ||
      !height
    ) {
      return null;
    }
    // pdfmake's SVG reader knows no currentColor: the text's black.
    return { svg: svg.replace(/currentColor/g, "#000000"), width, height };
  } catch {
    return null;
  }
}

/** The node pdfmake lays out for a placeholder: centred, no wider than the text. */
export function formulaPdfNode(
  spec: FormulaSpec,
  drawn: FormulaSvg | null,
): Content {
  if (!drawn) return spec.fallback;
  return {
    svg: drawn.svg,
    width: Math.min(spec.maxWidth, drawn.width),
    alignment: "center",
    margin: [0, 6, 0, 10],
    ...(spec.faded ? { opacity: 0.35 } : {}),
  } as Content;
}
