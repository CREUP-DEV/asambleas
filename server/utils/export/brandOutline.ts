/**
 * The letterhead's lettering as glyph outlines: the band's label and the
 * draft watermark, drawn with Raleway Bold (brand.ts says why outlines).
 *
 * fontkit, which reads the font, takes some 5 MB of heap that would stay in
 * the app for the whole session after its first export, so the app does not
 * load it: pdfFrame (pdfBuilder.ts) leaves a placeholder (`PDF_OUTLINE_KEY`)
 * where the band or the watermark goes, and the render process, whose pdfkit
 * loads fontkit anyway, draws it while it reads the definition
 * (pdfSerial.ts, parseDefinition). A brand that carries a font (the tests')
 * gets the outlines drawn here, with the same functions.
 *
 * Both functions travel to the render process as source (pdfRender.ts embeds
 * them with toString), so each is self-contained: no imports, no names from
 * this module, no named inner functions; brandOutlineNode gets the geometry
 * and brandTextOutline as arguments.
 */

import type { Font } from "fontkit";

/** The key the definition writes a placeholder's spec under. */
export const PDF_OUTLINE_KEY = "$pdfOutline";

/** What a placeholder stands for: never under `text` (pdfSerial.ts splits those). */
export interface BrandOutlineSpec {
  kind: "band" | "watermark";
  label: string;
}

/** The page and the band, in points (brand.ts, BRAND_OUTLINE_GEOMETRY). */
export interface BrandOutlineGeometry {
  pageWidth: number;
  pageHeight: number;
  /** The band's left edge, its top in the template, and its width. */
  band: { x: number; y: number; width: number };
  /** Room the label leaves below it, above the bottom of the page. */
  bandLabelBottom: number;
  red: string;
}

/** The node pdfmake draws: an SVG at a fixed place on the page. */
export interface BrandOutlineNode {
  svg: string;
  width: number;
  height: number;
  absolutePosition: { x: number; y: number };
}

/** Glyph outlines of `text` at `size` points, baseline at y 0, and its width. */
export function brandTextOutline(
  font: Font,
  text: string,
  size: number,
): { d: string; width: number } {
  const run = font.layout(text);
  const scale = size / font.unitsPerEm;
  let x = 0;
  const parts: string[] = [];
  for (let index = 0; index < run.glyphs.length; index += 1) {
    const glyph = run.glyphs[index]!;
    const position = run.positions[index]!;
    // Font units point up; SVG's y points down.
    parts.push(
      glyph.path
        .scale(scale, -scale)
        .translate(x + position.xOffset * scale, -position.yOffset * scale)
        .toSVG(),
    );
    x += position.xAdvance * scale;
  }
  return { d: parts.join(" "), width: x };
}

/**
 * The band or the watermark of `spec` as the node pdfmake draws.
 *
 * - The watermark ("BORRADOR") runs across the page as outlines, not text:
 *   as text, its rotated box covers the whole page, so selecting the text
 *   around it highlights a huge block, and copying or reading the page aloud
 *   picks the word up on every page. Diagonal like pdfmake's own watermark,
 *   three quarters of the diagonal long, faint burgundy.
 * - The band carries its label bottom to top in white Raleway Bold 14 pt,
 *   ending just below the rounded top: pdfmake's SVG text cannot reach fonts
 *   registered in its virtual file system. Without `font` the band has no
 *   label. A label too long for the template's band (the association's full
 *   name, on the acta de acuerdos) makes it start higher, as CREUP's record
 *   does, never smaller.
 */
export function brandOutlineNode(
  spec: BrandOutlineSpec,
  font: Font | null,
  geometry: BrandOutlineGeometry,
  outline: (
    font: Font,
    text: string,
    size: number,
  ) => { d: string; width: number },
): BrandOutlineNode {
  const { pageWidth, pageHeight, band, red } = geometry;
  if (spec.kind === "watermark") {
    const diagonal = Math.hypot(pageWidth, pageHeight);
    const angle = (-Math.atan2(pageHeight, pageWidth) * 180) / Math.PI;
    const unit = outline(font!, spec.label, 100);
    const size = (100 * diagonal * 0.75) / unit.width;
    const drawn = outline(font!, spec.label, size);
    // Raleway's capitals rise about 0.71 em above the baseline.
    const lift = (size * 0.71) / 2;
    return {
      svg:
        `<svg xmlns="http://www.w3.org/2000/svg" width="${pageWidth}" height="${pageHeight}" viewBox="0 0 ${pageWidth} ${pageHeight}">` +
        `<path transform="translate(${(pageWidth / 2).toFixed(2)} ${(pageHeight / 2).toFixed(2)}) rotate(${angle.toFixed(3)}) translate(${(-drawn.width / 2).toFixed(2)} ${lift.toFixed(2)})" fill="${red}" fill-opacity="0.07" d="${drawn.d}"/>` +
        `</svg>`,
      width: pageWidth,
      height: pageHeight,
      absolutePosition: { x: 0, y: 0 },
    };
  }
  let top: number = band.y;
  let text = "";
  if (font) {
    const drawn = outline(font, spec.label, 14);
    top = Math.min(
      band.y,
      pageHeight - (drawn.width + 11 + geometry.bandLabelBottom),
    );
    // Rotated a quarter turn back, the baseline runs up the band 21.5 pt
    // from its left edge, and the label ends 11 pt below its top.
    text = `<path transform="translate(21.5 11) rotate(-90) translate(${(-drawn.width).toFixed(2)} 0)" fill="#ffffff" d="${drawn.d}"/>`;
  }
  const height = pageHeight - top;
  return {
    svg:
      `<svg xmlns="http://www.w3.org/2000/svg" width="${band.width}" height="${height.toFixed(2)}" viewBox="0 0 ${band.width} ${height.toFixed(2)}">` +
      // Taller than the page, so only the top corners show rounded.
      `<rect x="0" y="0" width="${band.width}" height="${(height + 8).toFixed(2)}" rx="4" ry="4" fill="${red}"/>` +
      text +
      `</svg>`,
    width: band.width,
    height,
    absolutePosition: { x: band.x, y: top },
  };
}
