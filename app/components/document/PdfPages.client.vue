<script lang="ts">
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import legacyWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { scrollParentOf } from "~/utils/scrollAnchor";
import {
  inVisualViewport,
  maxCanvasPixels,
  needsRedraw,
  pageBoxWidth,
  pageFitFactor,
  pageRenderScale,
} from "~/utils/pdfZoom";
import { createPdfCache, type LoadedPdf, type PdfLease } from "./-pdfCache";

type PdfJs = typeof import("pdfjs-dist");

let pdfjsLoad: Promise<PdfJs> | null = null;
/**
 * pdf.js, once per tab, with its worker set. The modern build calls
 * `Promise.withResolvers`, which Safari only has from 17.4 (every browser
 * on an iPhone with iOS 16): there the legacy build goes, with its own
 * worker (the modern worker calls it too), which brings the polyfills.
 * Everything else takes the modern one. Its text layer (`TextLayer`)
 * comes from the same module as the document. A failed import is
 * forgotten, so «Reintentar» tries it again.
 */
function loadPdfjs(): Promise<PdfJs> {
  pdfjsLoad ??= (async () => {
    const legacy =
      typeof (Promise as { withResolvers?: unknown }).withResolvers !==
      "function";
    // The same API: only the classes' private fields tell the two builds'
    // types apart.
    const pdfjs = legacy
      ? ((await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfJs)
      : await import("pdfjs-dist");
    pdfjs.GlobalWorkerOptions.workerSrc = legacy ? legacyWorkerUrl : workerUrl;
    return pdfjs;
  })().catch((error: unknown) => {
    pdfjsLoad = null;
    throw error;
  });
  return pdfjsLoad;
}

/** Reads a PDF and the size of every page, asked of the worker side by side. */
async function openPdf(url: string): Promise<LoadedPdf<PDFDocumentProxy>> {
  const pdfjs = await loadPdfjs();
  // The server answers Range requests: a long PDF comes in 1 MB parts, the
  // ones the first pages need before the rest.
  const document = await pdfjs.getDocument({
    url,
    isEvalSupported: false,
    rangeChunkSize: 1 << 20,
  }).promise;
  try {
    const pages = await Promise.all(
      Array.from({ length: document.numPages }, (_, index) =>
        document.getPage(index + 1),
      ),
    );
    const sizes = pages.map((page) => {
      const viewport = page.getViewport({ scale: 1 });
      return { width: viewport.width, height: viewport.height };
    });
    return { document, sizes };
  } catch (error) {
    void document.destroy();
    throw error;
  }
}

/**
 * The PDFs this tab keeps loaded (createPdfCache): closing a PDF's window
 * or leaving its page and coming back draws it at once. The last two that
 * nobody shows stay; the file is downloaded again only when it is not one.
 */
const pdfDocuments = createPdfCache<PDFDocumentProxy>({
  open: openPdf,
  close: (document) => void document.destroy(),
  keep: 2,
});
</script>

<script setup lang="ts">
/**
 * A PDF drawn by the platform itself (pdf.js), page after page at the
 * width of its container: the one PDF viewer of the platform (user's
 * decisions of 2026-11-18 and 2026-11-19). It reads the same on a phone, it
 * scrolls with the page (so reaching its end marks it read), and the
 * session can tell where it is scrolled so the projection follows the Mesa
 * page by page, which the browser's own viewer never tells. Each page is a
 * `[data-page]` block (from 1) sized before it is drawn, so positions line
 * up before the pages render. Client only (`.client`).
 *
 * - A page is drawn once it comes near the view and its pixels, with what
 *   pdf.js keeps to draw it (`page.cleanup`), are freed once it is far from
 *   it or the view goes: a drawn page weighs some 18 MB, so a long PDF kept
 *   whole would hold hundreds of megabytes.
 * - With `textLayer` (the default) every page also gets pdf.js's text layer,
 *   transparent over the drawing, so its text can be selected, copied,
 *   found with the browser's search and read by a screen reader, and its
 *   links to the web open in a new tab (other links are left out): the
 *   pages near the view first, the rest while the browser is idle. The
 *   session and the projection, which only show the pages, leave both out.
 *
 * - The PDF itself, read and with every page's size, stays loaded in the
 *   tab once the component goes (pdfDocuments, the last two nobody shows),
 *   so opening it again draws its pages without downloading it again.
 *
 * - Sharp however it is shown (pageRenderScale): drawn at the screen's pixel
 *   ratio, and, once the reader pinches the page to zoom in
 *   (`visualViewport.scale`), the pages in sight are drawn again at that
 *   scale a moment after the gesture rests, and back at their own once it
 *   is undone or they leave the sight. No canvas passes `maxCanvasPixels`
 *   (fewer on iOS and Android), past which Mobile Safari draws nothing. A
 *   page on show keeps its drawing until the new one is ready.
 * - `zoom` (DocumentPdfViewer's buttons on a touch screen) makes the pages
 *   that many times the column's width, scrolled sideways in their own box
 *   (which never scrolls up or down, so the box that does stays the one the
 *   page scrolls in), with the page at the top of the view kept there.
 * - `fitRem` (DocumentPdfViewer) gives an upright page a width of its own,
 *   and a landscape one as much more as makes it as tall, up to the
 *   column's (pageBoxWidth, E-047): a landscape page then grows into the
 *   room beside the upright ones instead of coming out some 30 % smaller.
 *   Each page's drawing and `--scale-factor` follow its own width. Without
 *   it (the session, Directo, the projection) every page takes the column.
 *
 * Emits `ready` once every page has its size, and again after the width
 * changes, so the caller can scroll to where it should be.
 */
const props = withDefaults(
  defineProps<{
    url: string;
    /** Names the pages for screen readers. */
    title: string;
    /** The text and the links over the pages. */
    textLayer?: boolean;
    /**
     * The link to the file in the line shown when the PDF cannot be drawn.
     * Left out where the page already offers that way (DocumentPdfViewer's
     * «Abrir en una pestaña nueva») or where nobody clicks (the projection).
     */
    fileLink?: boolean;
    /** The pages' width as times the column's (1: the column's own). */
    zoom?: number;
    /**
     * An upright page's width, in rem; a landscape page takes more, as
     * wide as makes it as tall, and the column caps both (pageBoxWidth).
     * Left out, every page takes the column's width.
     */
    fitRem?: number;
    /** Pages narrower than the column go in its middle (else at its start). */
    centered?: boolean;
  }>(),
  {
    textLayer: true,
    fileLink: true,
    zoom: 1,
    fitRem: undefined,
    centered: false,
  },
);

/** The zoom asked, never below the column's width. */
const zoomFactor = computed(() =>
  Number.isFinite(props.zoom) && props.zoom > 1 ? props.zoom : 1,
);
/** The upright page's width asked (`fitRem`), or none. */
const fit = computed(() =>
  props.fitRem !== undefined &&
  Number.isFinite(props.fitRem) &&
  props.fitRem > 0
    ? props.fitRem
    : undefined,
);

const emit = defineEmits<{ ready: []; failed: [] }>();

const { t } = useI18n();

interface PageSize {
  width: number;
  height: number;
}

const root = ref<HTMLElement | null>(null);
const sizes = ref<PageSize[]>([]);
/**
 * The PDF could not be read. Either this or `drawFailed` shows one line,
 * with a button to the file itself (`fileLink`) that the browser opens in
 * its own viewer, the way out where pdf.js cannot run at all, and, when the
 * read failed, «Reintentar», which reads it again (the tab's PDFs forget a
 * failed read). A page that failed to draw tries again when it comes back
 * into view.
 */
const failed = ref(false);
const width = ref(0);
/** A page failed to draw (not a drawing let go for another). */
const drawFailed = ref(false);

let pdf: PDFDocumentProxy | null = null;
/** This component's hold on the PDF it shows (pdfDocuments). */
let lease: PdfLease<PDFDocumentProxy> | null = null;
let observer: IntersectionObserver | null = null;
/** Pages drawn, or being drawn, at the current width. */
const drawn = new Set<number>();
/**
 * Pages whose drawing is on show: the others show a skeleton over their
 * box, so a page never reads as a blank sheet while it loads.
 */
const shown = shallowRef<ReadonlySet<number>>(new Set());
function markShown(number: number, value: boolean): void {
  if (shown.value.has(number) === value) return;
  const next = new Set(shown.value);
  if (value) next.add(number);
  else next.delete(number);
  shown.value = next;
}
/** The render under way of each page. */
const renders = new Map<number, RenderTask>();
/** The scale each page on show was drawn at, to tell when to draw it again. */
const renderedScales = new Map<number, number>();
/** The most pixels a page's canvas holds on this device. */
const maxPixels = maxCanvasPixels({
  userAgent: navigator.userAgent,
  platform: navigator.platform,
  maxTouchPoints: navigator.maxTouchPoints,
});
/**
 * The pages this view has drawn, to free what pdf.js keeps of each
 * (`page.cleanup`) once it is freed: the tab keeps the PDF itself
 * (pdfDocuments), and without it every page once drawn would hold its
 * operator list and its decoded images for as long as the PDF stays.
 */
const pdfPages = new Map<number, PDFPageProxy>();
/** Bumped whenever a page's drawing is started or freed. */
const pageTokens = new Map<number, number>();
let loadToken = 0;
/**
 * Pages whose text layer is built, or being built, for the PDF on show.
 * Unlike the drawing, a layer stays once built (it weighs little), so
 * `free` leaves it.
 */
const layered = new Set<number>();

const pageSelector = (number: number) => `[data-page="${number}"]`;
const pageElement = (number: number) =>
  root.value?.querySelector<HTMLElement>(pageSelector(number)) ?? null;

/**
 * Shows the PDF at `url`, leased from the tab's PDFs (pdfDocuments): one
 * already loaded takes its pages' sizes at once, so it opens again with
 * no skeleton and only the pages in view to draw.
 */
function load(url: string): void {
  const token = ++loadToken;
  failed.value = false;
  drawFailed.value = false;
  freeAll();
  layered.clear();
  shown.value = new Set();
  lease?.release();
  pdf = null;
  const next = pdfDocuments.lease(url);
  lease = next;
  if (next.loaded) {
    show(next.loaded, token);
    return;
  }
  sizes.value = [];
  next.ready.then(
    (loaded) => show(loaded, token),
    () => {
      if (token !== loadToken) return;
      failed.value = true;
      emit("failed");
    },
  );
}

async function show(
  loaded: LoadedPdf<PDFDocumentProxy>,
  token: number,
): Promise<void> {
  if (token !== loadToken) return;
  pdf = loaded.document;
  sizes.value = loaded.sizes;
  await nextTick();
  if (token !== loadToken) return;
  observePages();
  emit("ready");
  if (props.textLayer) queueLayers(token);
}

function bumpToken(number: number): number {
  const token = (pageTokens.get(number) ?? 0) + 1;
  pageTokens.set(number, token);
  return token;
}

/** One rem in CSS pixels, for `fitRem`; read again with each new width. */
let remPx = 16;
function readRem(): void {
  const value = Number.parseFloat(
    getComputedStyle(window.document.documentElement).fontSize,
  );
  remPx = value > 0 ? value : 16;
}
readRem();

/**
 * The width of a page's box in CSS pixels (pageBoxWidth): the column's, or
 * its own with `fitRem`, times the zoom. Its CSS width (`pageStyle`) says
 * the same.
 */
function boxWidth(size: PageSize): number {
  return pageBoxWidth({
    column: width.value,
    zoom: zoomFactor.value,
    fit: fit.value === undefined ? undefined : fit.value * remPx,
    pageWidth: size.width,
    pageHeight: size.height,
  });
}

/**
 * A page's box: its shape, its width (with `fitRem`, the narrower of the
 * column and its own, as pageBoxWidth; else the column's) times the zoom,
 * and the scale its text layer is laid at.
 */
function pageStyle(size: PageSize): Record<string, string | number> {
  const zoom = zoomFactor.value;
  const style: Record<string, string | number> = {
    aspectRatio: `${size.width} / ${size.height}`,
    "--scale-factor": size.width > 0 ? boxWidth(size) / size.width : 0,
  };
  if (fit.value !== undefined) {
    const own = fit.value * pageFitFactor(size.width, size.height);
    style.width = `calc(${zoom} * min(100%, ${own}rem))`;
  } else if (zoom > 1) {
    style.width = `${zoom * 100}%`;
  }
  return style;
}

/** The loading and failed lines keep to an upright page's width. */
const columnStyle = computed(() =>
  fit.value === undefined ? undefined : { maxWidth: `${fit.value}rem` },
);

/**
 * The pinch zoom a page is seen at: the visual viewport's scale when the
 * page shows in it, else 1 (a page out of sight is never drawn sharper).
 */
function pinchFor(number: number): number {
  const view = window.visualViewport;
  const scale = view?.scale ?? 1;
  if (!view || !(scale > 1.01)) return 1;
  const element = pageElement(number);
  if (!element) return 1;
  return inVisualViewport(element.getBoundingClientRect(), view) ? scale : 1;
}

/** The scale a page is to be drawn at now (pageRenderScale). */
function scaleFor(number: number, size: PageSize): number {
  return pageRenderScale({
    boxWidth: boxWidth(size),
    pageWidth: size.width,
    pageHeight: size.height,
    ratio: window.devicePixelRatio || 1,
    pinch: pinchFor(number),
    maxPixels,
  });
}

async function draw(number: number): Promise<void> {
  if (!pdf || drawn.has(number) || width.value <= 0) return;
  const document = pdf;
  drawn.add(number);
  const token = bumpToken(number);
  const previous = renders.get(number);
  if (previous) {
    // A canvas takes one render at a time: let the old one go first.
    previous.cancel();
    await previous.promise.catch(() => {});
  }
  let canvas: HTMLCanvasElement | null = null;
  let target: HTMLCanvasElement | null = null;
  try {
    const page = await document.getPage(number);
    canvas = pageElement(number)?.querySelector("canvas") ?? null;
    if (!canvas || token !== pageTokens.get(number)) return;
    pdfPages.set(number, page);
    const base = page.getViewport({ scale: 1 });
    const scale = scaleFor(number, base);
    const viewport = page.getViewport({ scale });
    const pixelWidth = Math.floor(viewport.width);
    const pixelHeight = Math.floor(viewport.height);
    // A page on show keeps its drawing while the new one is made apart,
    // then copied over at once: drawing again (a new width, a zoom, a
    // pinch) never blanks it.
    target =
      canvas.width > 0 && shown.value.has(number)
        ? window.document.createElement("canvas")
        : canvas;
    target.width = pixelWidth;
    target.height = pixelHeight;
    const context = target.getContext("2d");
    if (!context) throw new Error("No 2D context for the page's canvas");
    const task = page.render({ canvasContext: context, viewport });
    renders.set(number, task);
    await task.promise;
    if (renders.get(number) === task) renders.delete(number);
    if (token !== pageTokens.get(number)) return;
    if (target !== canvas) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      canvas.getContext("2d")?.drawImage(target, 0, 0);
    }
    renderedScales.set(number, scale);
    markShown(number, true);
    // Drawn for a pinch that may have moved on while it was drawn.
    if (pinched) scheduleSharpness();
  } catch (error) {
    if (token !== pageTokens.get(number)) return;
    drawn.delete(number);
    // pdf.js rejects a cancelled render (the page was freed or redrawn):
    // only another error means the page cannot be drawn.
    const cancelled =
      (error as { name?: unknown } | null)?.name ===
      "RenderingCancelledException";
    if (!cancelled) drawFailed.value = true;
  } finally {
    // The canvas drawn apart, copied or not, lets its pixels go.
    if (target && target !== canvas) {
      target.width = 0;
      target.height = 0;
    }
  }
}

/** The pinch zoom is on (or was, with pages drawn for it). */
let pinched = false;
let sharpTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Draws again the pages on show whose drawing no longer fits how they are
 * seen: sharper once pinched into sight, back to their own scale once the
 * pinch is undone or they leave the sight (a drawing at a pinch's scale
 * weighs that scale squared).
 */
function refreshSharpness(): void {
  if (!pdf || width.value <= 0) return;
  for (const number of [...drawn]) {
    const drawnAt = renderedScales.get(number);
    // Still being drawn: its end looks again (`draw`).
    if (drawnAt === undefined) continue;
    const size = sizes.value[number - 1];
    if (!size) continue;
    if (needsRedraw(drawnAt, scaleFor(number, size))) {
      drawn.delete(number);
      void draw(number);
    }
  }
  pinched = (window.visualViewport?.scale ?? 1) > 1.01;
}

function scheduleSharpness(): void {
  clearTimeout(sharpTimer);
  sharpTimer = setTimeout(refreshSharpness, 250);
}

/**
 * A pinch, or a move while pinched (the visual viewport's or any box's
 * scroll), looks again once it rests. Without a pinch, nothing to do.
 */
function onViewportChange(): void {
  const scale = window.visualViewport?.scale ?? 1;
  if (!(scale > 1.01) && !pinched) return;
  pinched = true;
  scheduleSharpness();
}

if (window.visualViewport) {
  useEventListener(window.visualViewport, "resize", onViewportChange);
  useEventListener(window.visualViewport, "scroll", onViewportChange);
}
useEventListener(window, "scroll", onViewportChange, {
  capture: true,
  passive: true,
});

/**
 * Frees a page's pixels and what pdf.js keeps to draw it (its operator list
 * and images): it is drawn again when it comes back. A render still
 * settling from `cancel` keeps pdf.js from cleaning at once; it cleans a
 * few seconds after it ends, unless the page is drawn again first. Another
 * view of the same PDF shares the page: its drawing stays, and only its
 * next redraw reads the page again.
 */
function free(number: number): void {
  bumpToken(number);
  drawn.delete(number);
  renders.get(number)?.cancel();
  pdfPages.get(number)?.cleanup();
  pdfPages.delete(number);
  renderedScales.delete(number);
  const canvas = pageElement(number)?.querySelector("canvas");
  if (canvas && canvas.width > 0) {
    canvas.width = 0;
    canvas.height = 0;
  }
  markShown(number, false);
}

function freeAll(): void {
  for (const number of [...drawn]) free(number);
  for (const task of renders.values()) task.cancel();
  renders.clear();
  // Pages drawn at an old width and not drawn again since.
  for (const page of pdfPages.values()) page.cleanup();
  pdfPages.clear();
  renderedScales.clear();
}

function observePages(): void {
  observer?.disconnect();
  if (!root.value) return;
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const number = Number((entry.target as HTMLElement).dataset.page);
        if (!(number > 0)) continue;
        if (entry.isIntersecting) {
          void draw(number);
          // Its text and links first: the reader is here.
          if (props.textLayer) void buildLayer(number, loadToken);
        } else free(number);
      }
    },
    // A page and a half ahead, so scrolling never shows a blank page; past
    // that a page is freed. Measured against the box that scrolls (a page
    // panel, the console's column, the projection's box): against the
    // window, a margin never reaches past that box's edge.
    { root: scrollParentOf(root.value), rootMargin: "150% 0px" },
  );
  for (const element of root.value.querySelectorAll("[data-page]")) {
    observer.observe(element);
  }
}

/** Only links to the web or to an address leave the PDF. */
function safeLink(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    return ["http:", "https:", "mailto:"].includes(parsed.protocol)
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}

/**
 * The text layer and the links of one page, at the page's own scale
 * (`--scale-factor` on the page follows the width, so a resize needs
 * nothing here). Once per page and PDF (`layered`).
 */
async function buildLayer(number: number, token: number): Promise<void> {
  const document = pdf;
  if (!document || token !== loadToken || layered.has(number)) return;
  layered.add(number);
  try {
    const { TextLayer } = await loadPdfjs();
    const page = await document.getPage(number);
    const element = pageElement(number);
    const textBox = element?.querySelector<HTMLElement>(".textLayer");
    const linkBox = element?.querySelector<HTMLElement>(".pdf-links");
    if (!textBox || !linkBox || token !== loadToken) return;
    const viewport = page.getViewport({ scale: 1 });
    const textLayer = new TextLayer({
      textContentSource: page.streamTextContent(),
      container: textBox,
      viewport,
    });
    await textLayer.render();
    for (const annotation of await page.getAnnotations({
      intent: "display",
    })) {
      if (annotation.subtype !== "Link") continue;
      const href = safeLink(annotation.url);
      if (!href || !Array.isArray(annotation.rect)) continue;
      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(
        annotation.rect,
      );
      const link = window.document.createElement("a");
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.title = href;
      link.setAttribute(
        "aria-label",
        `${href} ${t("document.file.opensNewTab")}`,
      );
      link.style.left = `${(100 * Math.min(x1, x2)) / viewport.width}%`;
      link.style.top = `${(100 * Math.min(y1, y2)) / viewport.height}%`;
      link.style.width = `${(100 * Math.abs(x2 - x1)) / viewport.width}%`;
      link.style.height = `${(100 * Math.abs(y2 - y1)) / viewport.height}%`;
      linkBox.append(link);
    }
  } catch {
    // A page without its text still reads as a drawing.
  }
}

/** Pages whose layers one idle moment builds. */
const LAYER_BATCH = 5;

/**
 * The layers of the pages the reader has not reached, a few at a time while
 * the browser is idle, so the browser's search and a screen reader still
 * cover the whole PDF; the pages coming into view build theirs at once
 * (the observer). Stops when another PDF loads or the view goes.
 */
function queueLayers(token: number): void {
  const whenIdle = (callback: () => void): void => {
    if ("requestIdleCallback" in window) {
      window.requestIdleCallback(callback, { timeout: 2000 });
    } else {
      // Safari has no idle callback.
      setTimeout(callback, 200);
    }
  };
  let next = 1;
  const step = async (): Promise<void> => {
    const total = pdf?.numPages ?? 0;
    let built = 0;
    while (token === loadToken && next <= total && built < LAYER_BATCH) {
      const number = next++;
      if (layered.has(number)) continue;
      await buildLayer(number, token);
      built++;
    }
    if (token === loadToken && next <= total) whenIdle(() => void step());
  };
  whenIdle(() => void step());
}

// A new width draws the pages again, sharp, and the caller scrolls back.
let resizeTimer: ReturnType<typeof setTimeout> | undefined;
useResizeObserver(root, (entries) => {
  readRem();
  const next = Math.round(entries[0]?.contentRect.width ?? 0);
  if (next === width.value) return;
  const first = width.value === 0;
  width.value = next;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(
    () => {
      // The pages keep their old drawing until they are drawn again.
      drawn.clear();
      observePages();
      if (sizes.value.length > 0) emit("ready");
    },
    first ? 0 : 150,
  );
});

/** The box the pages scroll sideways in once zoomed past the column. */
const strip = ref<HTMLElement | null>(null);

/**
 * A new zoom keeps the reader where they were: the page at the top of the
 * view, as far into it (when the view is inside the PDF), and the middle of
 * what shows sideways. The pages are then drawn again at their new width.
 */
watch(zoomFactor, async () => {
  const element = root.value;
  if (!element) return;
  const box = scrollParentOf(element);
  const viewTop = box ? box.getBoundingClientRect().top : 0;
  // The first page not wholly above the view, whatever its top: one that
  // starts in the gap below the page before, or right at the view's top,
  // moves as much as the pages above it grow (its offset is then a little
  // negative, or 0). Only the first page starting below the view needs no
  // anchor: nothing of the PDF above it grows.
  let anchor: { number: number; offset: number } | null = null;
  for (const page of element.querySelectorAll<HTMLElement>("[data-page]")) {
    const rect = page.getBoundingClientRect();
    if (rect.bottom <= viewTop) continue;
    const number = Number(page.dataset.page);
    if (rect.height > 0 && (rect.top < viewTop || number > 1)) {
      anchor = { number, offset: (viewTop - rect.top) / rect.height };
    }
    break;
  }
  const sideways = strip.value;
  const middle =
    sideways && sideways.scrollWidth > 0
      ? (sideways.scrollLeft + sideways.clientWidth / 2) / sideways.scrollWidth
      : 0.5;
  await nextTick();
  if (anchor) {
    const rect = pageElement(anchor.number)?.getBoundingClientRect();
    if (rect) {
      const delta = rect.top + anchor.offset * rect.height - viewTop;
      if (box) box.scrollTop += delta;
      else window.scrollBy(0, delta);
    }
  }
  if (sideways) {
    sideways.scrollLeft = Math.max(
      0,
      middle * sideways.scrollWidth - sideways.clientWidth / 2,
    );
  }
  drawn.clear();
  observePages();
});

watch(
  () => props.url,
  (url) => void load(url),
  { immediate: true },
);

onBeforeUnmount(() => {
  loadToken++;
  observer?.disconnect();
  clearTimeout(resizeTimer);
  clearTimeout(sharpTimer);
  freeAll();
  // Kept for the next view of it (pdfDocuments), not destroyed.
  lease?.release();
  lease = null;
  pdf = null;
});
</script>

<template>
  <div
    ref="root"
    class="space-y-[clamp(0.5rem,1vw,1rem)]"
    role="document"
    :aria-label="t('workspace.text.pdfFrame', { title })"
  >
    <div
      v-if="failed || drawFailed"
      class="flex flex-col items-start gap-2"
      :class="centered && 'mx-auto'"
      :style="columnStyle"
      data-testid="pdf-pages-failed"
    >
      <p class="text-muted text-sm">{{ t("document.pdfPages.failed") }}</p>
      <div v-if="fileLink || failed" class="flex flex-wrap gap-2">
        <UButton
          v-if="fileLink"
          :to="url"
          external
          target="_blank"
          color="neutral"
          variant="outline"
          icon="i-lucide-external-link"
          class="max-sm:min-h-11"
          :label="t('document.pdfPages.open')"
          :aria-label="`${t('document.pdfPages.open')} ${t('document.file.opensNewTab')}`"
        />
        <UButton
          v-if="failed"
          color="neutral"
          variant="ghost"
          icon="i-lucide-refresh-ccw"
          class="max-sm:min-h-11"
          :label="t('document.pdfPages.retry')"
          @click="load(url)"
        />
      </div>
    </div>
    <div
      v-if="!failed && sizes.length === 0"
      class="space-y-3"
      :class="centered && 'mx-auto'"
      :style="columnStyle"
      role="status"
    >
      <span class="sr-only">{{ t("common.loading") }}</span>
      <USkeleton aria-hidden="true" class="aspect-[1/1.414] w-full" />
    </div>
    <!-- Zoomed past the column, the pages scroll sideways here; never up
         or down (`overflow-y-hidden`, not `auto`), so the box the page
         scrolls in stays the one scrollParentOf finds. -->
    <div
      v-if="sizes.length > 0"
      ref="strip"
      class="space-y-[clamp(0.5rem,1vw,1rem)]"
      :class="zoomFactor > 1 && 'overflow-x-auto overflow-y-hidden pb-1'"
    >
      <div
        v-for="(size, index) in sizes"
        :key="`${url}#${index}`"
        :data-page="index + 1"
        class="pdf-page border-default relative overflow-hidden rounded-md border bg-white shadow-sm"
        :class="centered && 'mx-auto'"
        :style="pageStyle(size)"
      >
        <canvas class="absolute inset-0 block size-full" aria-hidden="true" />
        <USkeleton
          v-if="!shown.has(index + 1)"
          class="absolute inset-0 rounded-none"
          aria-hidden="true"
        />
        <template v-if="textLayer">
          <div class="textLayer" />
          <div class="pdf-links" />
        </template>
      </div>
    </div>
  </div>
</template>

<style>
/* The text over a page (pdf.js's TextLayer): transparent, in place, so it
   is selected, found and read where the drawing shows it. From
   pdfjs-dist/web/pdf_viewer.css, only what the text layer itself uses. */
.pdf-page .textLayer {
  position: absolute;
  inset: 0;
  overflow: clip;
  line-height: 1;
  text-align: initial;
  text-size-adjust: none;
  forced-color-adjust: none;
  transform-origin: 0 0;
  caret-color: CanvasText;
  z-index: 1;
}
.pdf-page .textLayer :is(span, br) {
  color: transparent;
  position: absolute;
  white-space: pre;
  cursor: text;
  transform-origin: 0% 0%;
}
.pdf-page .textLayer span.markedContent {
  top: 0;
  height: 0;
}
.pdf-page .textLayer span[role="img"] {
  user-select: none;
  cursor: default;
}
.pdf-page .textLayer ::selection {
  background: color-mix(in srgb, AccentColor, transparent 75%);
}
.pdf-page .textLayer br::selection {
  background: transparent;
}
/* The links, over the text. */
.pdf-page .pdf-links {
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
}
.pdf-page .pdf-links a {
  position: absolute;
  pointer-events: auto;
}
.pdf-page .pdf-links a:hover {
  background: color-mix(in srgb, var(--ui-primary), transparent 85%);
}
.pdf-page .pdf-links a:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: 1px;
}
/* What pdf.js measures text with, never shown. */
.hiddenCanvasElement {
  position: absolute;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  display: none;
}
</style>
