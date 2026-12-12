import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import * as pdfmakeModule from "pdfmake";
import type { TFontDictionary } from "pdfmake/interfaces";
import { MATH_FAMILY, RALEWAY_EXT_FAMILY, SYMBOLS_FAMILY } from "./pdfSerial";
import { installWordJustify, wordJustifyShifts } from "./pdfJustify";
import { installPlainTocText } from "./pdfToc";

type PdfMake = typeof pdfmakeModule;

/**
 * pdfmake's in-memory file system shared by every document
 * (`sharedVirtualfs`; `virtualfs` until 0.3.13): each document reads it
 * through a file system of its own. Not part of its published types.
 */
interface VirtualFileSystem {
  existsSync(filename: string): boolean;
  writeFileSync(filename: string, content: Buffer): void;
}

// pdfmake 0.3 exports a CommonJS singleton whose methods live on its
// prototype, so the namespace object only carries them under `default`.
export const pdfmake: PdfMake =
  (pdfmakeModule as unknown as { default?: PdfMake }).default ?? pdfmakeModule;

/**
 * Raleway files bundled in server/assets/fonts: the latin subset the
 * interface serves too (@fontsource/raleway's latin files).
 */
export const RALEWAY_FILES = {
  normal: "Raleway-Regular.woff",
  bold: "Raleway-Bold.woff",
  italics: "Raleway-Italic.woff",
  bolditalics: "Raleway-BoldItalic.woff",
} as const;

/**
 * Raleway's latin-ext cut (@fontsource/raleway's latin-ext files), bundled
 * next to it: the letters the latin subset lacks, which the serializer puts
 * in this family (pdfSerial.ts, RALEWAY_EXT_FAMILY).
 */
export const RALEWAY_EXT_FILES = {
  normal: "RalewayExt-Regular.woff",
  bold: "RalewayExt-Bold.woff",
  italics: "RalewayExt-Italic.woff",
  bolditalics: "RalewayExt-BoldItalic.woff",
} as const;

/**
 * Liberation Sans (SIL OFL 1.1, LICENSE-LiberationSans.txt; copied from
 * pdfjs-dist's standard_fonts), bundled next to Raleway: the signs neither
 * Raleway cut draws (≥, ≤, ≠, →, ←, ↔, ‰, №, ∞, √...), which the
 * serializer puts in this family (pdfSerial.ts, SYMBOLS_FAMILY).
 */
export const SYMBOLS_FILES = {
  normal: "LiberationSans-Regular.ttf",
  bold: "LiberationSans-Bold.ttf",
  italics: "LiberationSans-Italic.ttf",
  bolditalics: "LiberationSans-BoldItalic.ttf",
} as const;

/**
 * MathJax's Main font (SIL OFL 1.1, LICENSE-MathJax.txt; copied unmodified
 * from mathjax-full), bundled next to Raleway: the signs neither Raleway
 * cut nor Liberation Sans draws (⇒, ⇐, ⇔, ∀, ∃, ∈, ⊂, ∧, ∨...), which the
 * serializer puts in this family (pdfSerial.ts, MATH_FAMILY). It has no
 * italic cut with them: arrows and operators stand upright, so the italics
 * read the regular file and the bold italics the bold one.
 */
export const MATH_FILES = {
  normal: "MathJax_Main-Regular.woff",
  bold: "MathJax_Main-Bold.woff",
  italics: "MathJax_Main-Regular.woff",
  bolditalics: "MathJax_Main-Bold.woff",
} as const;

/** The font families every PDF is laid out with. */
export const PDF_FONT_FAMILIES = {
  Raleway: RALEWAY_FILES,
  [RALEWAY_EXT_FAMILY]: RALEWAY_EXT_FILES,
  [SYMBOLS_FAMILY]: SYMBOLS_FILES,
  [MATH_FAMILY]: MATH_FILES,
} as const;

/** Every font file the PDF families use, each once. */
export const PDF_FONT_FILES = [
  ...new Set([
    ...Object.values(RALEWAY_FILES),
    ...Object.values(RALEWAY_EXT_FILES),
    ...Object.values(SYMBOLS_FILES),
    ...Object.values(MATH_FILES),
  ]),
];

/**
 * One of the bundled font files (Raleway, its latin-ext cut, Liberation
 * Sans, MathJax_Main).
 */
export type PdfFontFile = (typeof PDF_FONT_FILES)[number];

/** PDF_FONT_FAMILIES as pdfmake's `setFonts` takes it (fresh copies). */
export function pdfFontFamilies(): TFontDictionary {
  return Object.fromEntries(
    Object.entries(PDF_FONT_FAMILIES).map(([family, files]) => [
      family,
      { ...files },
    ]),
  );
}

/**
 * Installs word-only justification (pdfJustify.ts) and the index's plain
 * lines (pdfToc.ts) in this process's pdfmake, as the render process does:
 * the same definition lays out the same here and there. False when
 * pdfmake's writer or measurer is not where expected.
 */
export function installPdfLayoutPatches(): boolean {
  try {
    const load = createRequire(import.meta.url);
    const internal = (name: string) => {
      const loaded = load(join(dirname(load.resolve("pdfmake")), name)) as {
        default?: unknown;
      };
      return loaded.default ?? loaded;
    };
    const justified = installWordJustify(
      internal("ElementWriter.js"),
      wordJustifyShifts,
    );
    const toc = installPlainTocText(internal("DocMeasure.js"));
    return justified && toc;
  } catch {
    return false;
  }
}

/**
 * Registers the PDF fonts (PDF_FONT_FAMILIES) and locks resource access
 * down, in this process (the tests), with the layout patches
 * (installPdfLayoutPatches). The app never lays a PDF out here: the render
 * process does it (pdfRender.ts) and registers the fonts and the patches the
 * same way.
 *
 * The font data goes into pdfmake's shared virtual file system and the
 * fonts are referenced by file name, which it resolves there before any
 * local path; a plain family of file names also crosses to the render
 * process as JSON. Remote URLs and local files stay forbidden.
 */
export function registerPdfFonts(files: Record<PdfFontFile, Buffer>): void {
  installPdfLayoutPatches();
  const vfs = (pdfmake as unknown as { sharedVirtualfs: VirtualFileSystem })
    .sharedVirtualfs;
  for (const name of PDF_FONT_FILES) {
    vfs.writeFileSync(name, files[name]);
  }
  pdfmake.setFonts(pdfFontFamilies());
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmake.setLocalAccessPolicy(() => false);
}
