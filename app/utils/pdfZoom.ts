/**
 * The maths of how sharp a PDF page is drawn (DocumentPdfPages) and of the
 * zoom a touch screen offers over it (DocumentPdfViewer): pure, so it is
 * tested without a browser.
 */

/** The widths a touch screen offers, as times the column's width. */
export const PDF_ZOOM_STEPS = [1, 1.5, 2] as const;
/** The widest step. */
export const PDF_ZOOM_MAX = 2;

/** The next step in a direction, or the same at either end. */
export function stepZoom(current: number, direction: 1 | -1): number {
  const steps: readonly number[] = PDF_ZOOM_STEPS;
  if (direction > 0) {
    return steps.find((step) => step > current + 1e-6) ?? PDF_ZOOM_MAX;
  }
  return [...steps].reverse().find((step) => step < current - 1e-6) ?? 1;
}

/**
 * The most pixels one page's canvas may hold. A canvas past what the
 * browser allows draws nothing and says nothing (Mobile Safari), and every
 * drawn page weighs 4 bytes a pixel: on iOS and Android pdf.js's own viewer
 * keeps to 5 242 880 (`maxCanvasPixels` in pdfjs-dist/web/app_options),
 * elsewhere 16 M.
 */
export const MAX_CANVAS_PIXELS = 16_777_216;
export const MAX_CANVAS_PIXELS_MOBILE = 5_242_880;

export function maxCanvasPixels(device: {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
}): number {
  const ios =
    /\b(iPad|iPhone|iPod)(?=;)/.test(device.userAgent) ||
    // An iPad asks for the desktop site and calls itself a Mac.
    (device.platform === "MacIntel" && (device.maxTouchPoints ?? 0) > 1);
  const android = /Android/.test(device.userAgent);
  return ios || android ? MAX_CANVAS_PIXELS_MOBILE : MAX_CANVAS_PIXELS;
}

/**
 * The scale pdf.js draws a page at: its box's width in CSS pixels
 * (`boxWidth`, the column times the zoom) times the screen's pixel ratio
 * and the pinch zoom the reader has on it (`pinch`, `visualViewport.scale`,
 * 1 without it), so a page looks sharp however it is shown; never more
 * than `maxPixels` in all.
 */
export function pageRenderScale(input: {
  boxWidth: number;
  pageWidth: number;
  pageHeight: number;
  ratio: number;
  pinch?: number;
  maxPixels: number;
}): number {
  const { boxWidth, pageWidth, pageHeight, maxPixels } = input;
  if (!(boxWidth > 0 && pageWidth > 0 && pageHeight > 0)) return 0;
  const ratio = input.ratio > 0 ? input.ratio : 1;
  const pinch = Math.max(1, input.pinch ?? 1);
  const wanted = (boxWidth * ratio * pinch) / pageWidth;
  const most = Math.sqrt(maxPixels / (pageWidth * pageHeight));
  return Math.min(wanted, most);
}

/**
 * How many times an upright A4 page's width a page may take, where the
 * viewer gives that width (DocumentPdfPages' `fitRem`, E-047): 1 for an
 * upright page, whatever its size, and, for a landscape one, as many as
 * make it as tall as an upright A4 (its width over its height, over 1/√2:
 * 2 for a landscape A4). The column still caps it, so a landscape page
 * grows into the room beside the upright ones instead of coming out some
 * 30 % smaller than them.
 */
export function pageFitFactor(pageWidth: number, pageHeight: number): number {
  if (!(pageWidth > 0 && pageHeight > 0) || pageWidth <= pageHeight) return 1;
  return pageWidth / pageHeight / Math.SQRT1_2;
}

/**
 * The width of a page's box in CSS pixels: the column's (`column`) or,
 * with `fit` (an upright page's width, in CSS pixels), the narrower of the
 * column and `fit` times pageFitFactor; times the zoom (1 or more). The
 * page's CSS width says the same (DocumentPdfPages), so `--scale-factor`
 * and the drawing follow each page's own width.
 */
export function pageBoxWidth(input: {
  column: number;
  zoom: number;
  fit?: number;
  pageWidth: number;
  pageHeight: number;
}): number {
  const { column, fit, pageWidth, pageHeight } = input;
  if (!(column > 0)) return 0;
  const zoom = Number.isFinite(input.zoom) && input.zoom > 1 ? input.zoom : 1;
  const own =
    fit !== undefined && fit > 0
      ? Math.min(column, fit * pageFitFactor(pageWidth, pageHeight))
      : column;
  return own * zoom;
}

/** Whether a page drawn at `drawn` should be drawn again at `wanted`. */
export function needsRedraw(
  drawn: number | undefined,
  wanted: number,
): boolean {
  if (drawn === undefined || !(drawn > 0)) return true;
  return Math.abs(wanted - drawn) / drawn > 0.05;
}

/** A box in client coordinates (DOMRect's fields). */
export interface ClientBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * Whether a box (from `getBoundingClientRect`, in the layout viewport) shows
 * in the part of the page the reader sees once pinched: the visual
 * viewport, `offsetLeft`/`offsetTop` into the layout viewport and
 * `width`×`height` across.
 */
export function inVisualViewport(
  box: ClientBox,
  view: {
    offsetLeft: number;
    offsetTop: number;
    width: number;
    height: number;
  },
): boolean {
  return (
    box.bottom > view.offsetTop &&
    box.top < view.offsetTop + view.height &&
    box.right > view.offsetLeft &&
    box.left < view.offsetLeft + view.width
  );
}
