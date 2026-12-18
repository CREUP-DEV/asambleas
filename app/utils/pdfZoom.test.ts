import { describe, expect, it } from "vitest";
import {
  inVisualViewport,
  MAX_CANVAS_PIXELS,
  MAX_CANVAS_PIXELS_MOBILE,
  maxCanvasPixels,
  needsRedraw,
  pageBoxWidth,
  pageFitFactor,
  pageRenderScale,
  PDF_ZOOM_MAX,
  PDF_ZOOM_STEPS,
  stepZoom,
} from "./pdfZoom";

const A4 = { pageWidth: 595, pageHeight: 842 };

describe("stepZoom", () => {
  it("walks 100, 150 and 200 % and stops at either end", () => {
    expect(stepZoom(1, 1)).toBe(1.5);
    expect(stepZoom(1.5, 1)).toBe(2);
    expect(stepZoom(2, 1)).toBe(2);
    expect(stepZoom(2, -1)).toBe(1.5);
    expect(stepZoom(1.5, -1)).toBe(1);
    expect(stepZoom(1, -1)).toBe(1);
    expect(PDF_ZOOM_STEPS.at(-1)).toBe(PDF_ZOOM_MAX);
  });

  it("goes to the next step from a zoom between two", () => {
    expect(stepZoom(1.2, 1)).toBe(1.5);
    expect(stepZoom(1.2, -1)).toBe(1);
  });
});

describe("maxCanvasPixels", () => {
  it("keeps to pdf.js's figure on iOS, iPadOS and Android", () => {
    expect(
      maxCanvasPixels({
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 16_7 like Mac OS X) AppleWebKit/605.1.15",
      }),
    ).toBe(MAX_CANVAS_PIXELS_MOBILE);
    expect(
      maxCanvasPixels({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
        platform: "MacIntel",
        maxTouchPoints: 5,
      }),
    ).toBe(MAX_CANVAS_PIXELS_MOBILE);
    expect(
      maxCanvasPixels({
        userAgent:
          "Mozilla/5.0 (Linux; Android 14; CPH2581) AppleWebKit/537.36 Chrome/131 Mobile",
      }),
    ).toBe(MAX_CANVAS_PIXELS_MOBILE);
  });

  it("takes 16 M elsewhere", () => {
    expect(
      maxCanvasPixels({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
        platform: "MacIntel",
        maxTouchPoints: 0,
      }),
    ).toBe(MAX_CANVAS_PIXELS);
    expect(
      maxCanvasPixels({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131",
      }),
    ).toBe(MAX_CANVAS_PIXELS);
  });
});

describe("pageRenderScale", () => {
  it("draws the box's width at the screen's pixel ratio", () => {
    expect(
      pageRenderScale({
        boxWidth: 595,
        ratio: 2,
        maxPixels: MAX_CANVAS_PIXELS,
        ...A4,
      }),
    ).toBeCloseTo(2);
  });

  it("draws sharper by the pinch, never below the page's own scale", () => {
    const base = { boxWidth: 343, ratio: 3, maxPixels: MAX_CANVAS_PIXELS };
    const plain = pageRenderScale({ ...base, ...A4 });
    expect(pageRenderScale({ ...base, ...A4, pinch: 2 })).toBeCloseTo(
      plain * 2,
    );
    expect(pageRenderScale({ ...base, ...A4, pinch: 0.5 })).toBeCloseTo(plain);
  });

  it("never passes the most pixels a canvas may hold", () => {
    const scale = pageRenderScale({
      boxWidth: 686,
      ratio: 3,
      pinch: 3,
      maxPixels: MAX_CANVAS_PIXELS_MOBILE,
      ...A4,
    });
    const pixels = A4.pageWidth * scale * (A4.pageHeight * scale);
    expect(pixels).toBeLessThanOrEqual(MAX_CANVAS_PIXELS_MOBILE + 1);
    expect(pixels).toBeGreaterThan(MAX_CANVAS_PIXELS_MOBILE * 0.99);
  });

  it("is 0 without a box or a page", () => {
    expect(
      pageRenderScale({ boxWidth: 0, ratio: 2, maxPixels: 1, ...A4 }),
    ).toBe(0);
    expect(
      pageRenderScale({
        boxWidth: 300,
        ratio: 2,
        maxPixels: 1,
        pageWidth: 0,
        pageHeight: 842,
      }),
    ).toBe(0);
  });

  it("takes a missing pixel ratio as 1", () => {
    expect(
      pageRenderScale({
        boxWidth: 595,
        ratio: 0,
        maxPixels: MAX_CANVAS_PIXELS,
        ...A4,
      }),
    ).toBeCloseTo(1);
  });
});

describe("pageFitFactor", () => {
  it("is 1 for an upright page, whatever its size", () => {
    expect(pageFitFactor(595, 842)).toBe(1);
    expect(pageFitFactor(612, 792)).toBe(1);
    expect(pageFitFactor(500, 500)).toBe(1);
  });

  it("makes a landscape page as tall as an upright A4", () => {
    expect(pageFitFactor(842, 595)).toBeCloseTo(2, 2);
    expect(pageFitFactor(792, 612)).toBeCloseTo(1.83, 2);
  });

  it("is 1 without a size", () => {
    expect(pageFitFactor(0, 842)).toBe(1);
    expect(pageFitFactor(842, Number.NaN)).toBe(1);
  });
});

describe("pageBoxWidth", () => {
  const upright = { pageWidth: 595, pageHeight: 842 };
  const landscape = { pageWidth: 842, pageHeight: 595 };

  it("takes the column's width without a fit, times the zoom", () => {
    expect(pageBoxWidth({ column: 896, zoom: 1, ...landscape })).toBe(896);
    expect(pageBoxWidth({ column: 360, zoom: 2, ...upright })).toBe(720);
  });

  it("keeps an upright page to the fit and lets a landscape one grow to the column", () => {
    const fit = 896;
    expect(pageBoxWidth({ column: 1152, zoom: 1, fit, ...upright })).toBe(896);
    expect(pageBoxWidth({ column: 1152, zoom: 1, fit, ...landscape })).toBe(
      1152,
    );
    // Narrower than the fit, every page takes the column, as before.
    expect(pageBoxWidth({ column: 600, zoom: 1, fit, ...upright })).toBe(600);
    expect(pageBoxWidth({ column: 600, zoom: 1, fit, ...landscape })).toBe(600);
  });

  it("zooms each page's own width", () => {
    expect(
      pageBoxWidth({ column: 1000, zoom: 1.5, fit: 896, ...upright }),
    ).toBe(1344);
    expect(
      pageBoxWidth({ column: 1000, zoom: 1.5, fit: 896, ...landscape }),
    ).toBe(1500);
  });

  it("is 0 before the column is measured, and takes a zoom below 1 as 1", () => {
    expect(pageBoxWidth({ column: 0, zoom: 1, fit: 896, ...upright })).toBe(0);
    expect(pageBoxWidth({ column: 800, zoom: 0.5, ...upright })).toBe(800);
  });
});

describe("needsRedraw", () => {
  it("draws again past a 5 % difference, or when never drawn", () => {
    expect(needsRedraw(undefined, 2)).toBe(true);
    expect(needsRedraw(2, 2.04)).toBe(false);
    expect(needsRedraw(2, 2.2)).toBe(true);
    expect(needsRedraw(4, 2)).toBe(true);
  });
});

describe("inVisualViewport", () => {
  const view = { offsetLeft: 100, offsetTop: 400, width: 200, height: 300 };

  it("is true for a box overlapping the pinched view", () => {
    expect(
      inVisualViewport({ top: 0, bottom: 500, left: 0, right: 375 }, view),
    ).toBe(true);
  });

  it("is false for a box above, below or beside it", () => {
    expect(
      inVisualViewport({ top: 0, bottom: 400, left: 0, right: 375 }, view),
    ).toBe(false);
    expect(
      inVisualViewport({ top: 700, bottom: 900, left: 0, right: 375 }, view),
    ).toBe(false);
    expect(
      inVisualViewport({ top: 0, bottom: 900, left: 300, right: 600 }, view),
    ).toBe(false);
  });
});
