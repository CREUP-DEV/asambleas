<script setup lang="ts">
import { PDF_ZOOM_MAX, stepZoom } from "~/utils/pdfZoom";

/**
 * The uploaded PDF of a `file` document, or the signed convocatoria: its
 * pages drawn by the platform (DocumentPdfPages, with its text and links),
 * on every screen, phones included, with the way to open it in a new tab
 * (to zoom, print or save it) and, when given, one line about it (that it
 * cannot be amended, where its type usually is). A page that offers that
 * way itself leaves the button out (`openButton: false`). While there is no
 * PDF yet, a card says so.
 *
 * The pages scroll with the page, so an element right after this one comes
 * into view only once the whole PDF has been scrolled through.
 *
 * An upright page is at most 56rem wide (`max-w-4xl`, the column it always
 * had); a landscape page grows past it, up to 72rem (`max-w-6xl`), so it
 * is not some 30 % smaller than the upright ones (DocumentPdfPages'
 * `fitRem`, E-047). The line above the pages keeps to the 56rem. With
 * `centered` (the item reader, where the text is centred too) the column
 * and its pages go in the middle; else at the start, under a header
 * aligned to it (the document's page).
 */
const props = withDefaults(
  defineProps<{
    /** The PDF, or null while it has not been uploaded. */
    url: string | null;
    /** The document's title, which names the pages for screen readers. */
    title: string;
    /** The line about the PDF, if any. */
    description?: string;
    /** The card's description while there is none. */
    pendingDescription?: string;
    /** "Abrir en una pestaña nueva" above the pages. */
    openButton?: boolean;
    /** The column and the pages in the middle of the space (else at its start). */
    centered?: boolean;
  }>(),
  {
    description: undefined,
    pendingDescription: undefined,
    openButton: true,
    centered: false,
  },
);

/** An upright page's width, in rem: the column's `max-w-4xl`. */
const UPRIGHT_PAGE_REM = 56;

const { t } = useI18n();

/**
 * On a touch screen the pages, at the column's width, set a body of 11 pt
 * at some 7 px on a phone: «−» and «+» make them 100, 150 or 200 % of it
 * (DocumentPdfPages' `zoom`, scrolled sideways and drawn sharp at each),
 * and «Ajustar al ancho» brings them back. A mouse has the browser's zoom,
 * which draws them again too, so the buttons show only with a coarse
 * pointer. Pinching the page also draws them sharp (DocumentPdfPages).
 */
const coarse = useMediaQuery("(pointer: coarse)");
const zoom = ref(1);
/**
 * The pages are on show (DocumentPdfPages' `ready`): before that (loading)
 * or once they failed (its «Abrir el archivo» line), there is nothing to
 * zoom, so the buttons stay out.
 */
const pagesReady = ref(false);
const showZoom = computed(() => coarse.value && pagesReady.value);
watch(
  () => props.url,
  () => {
    zoom.value = 1;
    pagesReady.value = false;
  },
);
// A mouse or a trackpad taking over (a 2-in-1 leaving tablet mode) hides
// the buttons, and with them the zoom: the pages go back to the column.
watch(coarse, (value) => {
  if (!value) zoom.value = 1;
});
</script>

<template>
  <section
    v-if="url"
    class="max-w-6xl space-y-3"
    :class="centered && 'mx-auto'"
    :aria-label="t('workspace.text.file')"
    data-testid="document-pdf-viewer"
  >
    <div
      v-if="description || openButton || showZoom"
      class="flex max-w-4xl flex-wrap items-center justify-between gap-3"
      :class="centered && 'mx-auto'"
    >
      <p v-if="description" class="text-muted flex items-center gap-2 text-sm">
        <UIcon
          name="i-lucide-file-text"
          class="size-4 shrink-0"
          aria-hidden="true"
        />
        {{ description }}
      </p>
      <div class="ms-auto flex flex-wrap items-center gap-2">
        <div
          v-if="showZoom"
          role="group"
          :aria-label="t('document.pdfPages.zoom.label')"
          class="flex items-center gap-1"
          data-testid="pdf-zoom"
        >
          <!-- First, so the row (aligned to the end) grows to the left and
               «−» and «+» stay under the finger when it appears. -->
          <UButton
            v-if="zoom > 1"
            size="sm"
            color="neutral"
            variant="ghost"
            icon="i-lucide-move-horizontal"
            class="max-sm:min-h-11"
            :label="t('document.pdfPages.zoom.fit')"
            @click="zoom = 1"
          />
          <UButton
            size="sm"
            color="neutral"
            variant="ghost"
            icon="i-lucide-zoom-out"
            class="max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center"
            :aria-label="t('document.pdfPages.zoom.out')"
            :disabled="zoom <= 1"
            @click="zoom = stepZoom(zoom, -1)"
          />
          <span
            class="text-muted min-w-12 text-center text-sm tabular-nums"
            aria-live="polite"
          >
            {{ t("document.pdfPages.zoom.percent", { percent: zoom * 100 }) }}
          </span>
          <UButton
            size="sm"
            color="neutral"
            variant="ghost"
            icon="i-lucide-zoom-in"
            class="max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center"
            :aria-label="t('document.pdfPages.zoom.in')"
            :disabled="zoom >= PDF_ZOOM_MAX"
            @click="zoom = stepZoom(zoom, 1)"
          />
        </div>
        <UButton
          v-if="openButton"
          :to="url"
          external
          target="_blank"
          size="sm"
          color="neutral"
          variant="outline"
          icon="i-lucide-external-link"
          :label="t('workspace.text.openPdfTab')"
        />
      </div>
    </div>
    <ClientOnly>
      <DocumentPdfPages
        :key="url"
        :url="url"
        :title="props.title"
        :file-link="!openButton"
        :zoom="zoom"
        :fit-rem="UPRIGHT_PAGE_REM"
        :centered="centered"
        @ready="pagesReady = true"
        @failed="pagesReady = false"
      />
      <template #fallback>
        <USkeleton
          aria-hidden="true"
          class="aspect-[1/1.414] w-full max-w-4xl"
          :class="centered && 'mx-auto'"
        />
      </template>
    </ClientOnly>
  </section>

  <CommonEmptyState
    v-else
    icon="i-lucide-file-text"
    :title="t('workspace.text.file')"
    :description="pendingDescription ?? description"
    variant="outline"
    :class="centered && 'mx-auto'"
  />
</template>
