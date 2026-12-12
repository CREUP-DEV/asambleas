import { BRAND_FILES, type ExportBrand } from "./brand";
import { PDF_FONT_FILES, type PdfFontFile } from "./pdfmake";

/**
 * The files every export lays out with: the PDF fonts for the render process and
 * the letterhead's logos, read once from the server's bundled assets (a
 * build has no files on disk to read them from).
 */

let fonts: Record<PdfFontFile, Buffer> | null = null;
let brand: ExportBrand | null = null;

async function readServerAsset(path: string): Promise<Buffer> {
  const raw = await useStorage("assets:server").getItemRaw(path);
  if (!raw) {
    throw new Error(`PDF asset not found: ${path}`);
  }
  return Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
}

function readServerFont(name: PdfFontFile): Promise<Buffer> {
  return readServerAsset(`fonts/${name}`);
}

/**
 * The letterhead's logos, read once like the fonts. No font to draw the
 * band's label and the watermark with: the render process draws them
 * (brandOutline.ts), so fontkit stays out of this process.
 */
export async function loadBrand(): Promise<ExportBrand> {
  if (brand) return brand;
  const [creupLogo, esuLogo] = await Promise.all([
    readServerAsset(BRAND_FILES.creupLogo),
    readServerAsset(BRAND_FILES.esuLogo),
  ]);
  brand = { creupLogoPng: creupLogo, esuLogoPng: esuLogo };
  return brand;
}

/**
 * Raleway, its latin-ext cut and the sign font (Liberation Sans) for the
 * render process, read once.
 */
export async function loadPdfFonts(): Promise<Record<PdfFontFile, Buffer>> {
  if (fonts) return fonts;
  const names = PDF_FONT_FILES;
  const buffers = await Promise.all(names.map(readServerFont));
  fonts = Object.fromEntries(
    names.map((name, i) => [name, buffers[i]!]),
  ) as Record<PdfFontFile, Buffer>;
  return fonts;
}
