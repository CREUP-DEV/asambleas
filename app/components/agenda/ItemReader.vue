<script setup lang="ts">
import { documentApi } from "~/composables/document/-apiPaths";
import type { DocumentDto, DocumentSummaryDto } from "~~/shared/types/api";
import { kindAcceptsFile } from "~~/shared/utils/documentFormat";
import {
  amendDocumentPath,
  type TextSpan,
  unreadAmendmentsPath,
} from "~/composables/document/documentLinks";
import { affectsDocumentDto } from "~/composables/assembly/-liveFilters";
import {
  contentPages,
  documentPagesTarget,
  useDocumentPages,
} from "~/composables/document/useDocumentPages";
import { scrollParentOf } from "~/utils/scrollAnchor";
import { selectionExcerpt } from "~/components/amendment/-touchSelection";
import {
  foldOnScroll,
  settleFold,
  UNFOLDED,
  type FoldState,
} from "~/components/document/-fold";
import { AGREEMENTS_RECORD } from "~~/shared/constants/domain";

/**
 * The published documents of an agenda item, read in place: one on show at
 * a time, the PDF in the browser's viewer or the text as it was published,
 * so going through an item's documents never needs a page each.
 *
 * - With several documents, a row of tabs (each with its read mark); past
 *   ITEM_READER_MAX_TABS, "Documento 2 de 7" and a menu instead. Only the
 *   one on show is fetched; the ones already seen stay in memory.
 * - The one on show is in the address (`?doc=<slug>`), so its link can be
 *   shared and Back walks the documents read.
 * - The page shows over its title the reading bar of a document's page
 *   (DocumentReadBar) for the one on show: position among all the
 *   documents, what is left to read, "Marcar como leído", and "Anterior" /
 *   "Siguiente" in the order of the whole agenda, which open the document
 *   in its item's reader: past the item's last one comes the first of the
 *   next item. Its arrows ("6 de 69") come again after the text, so the
 *   next one opens without going back up.
 * - Reading only: the text shows clean, with no amendment marks. What the
 *   document holds besides (its amendments, the editor) is one button away,
 *   on the document's page: always "Ver enmiendas" (when it has any) or
 *   "Abrir documento", and "Presentar enmienda" (where the reader was) for
 *   whoever may amend it.
 *   The header with them stays in view while the document scrolls (from
 *   `sm` up; on a phone it would take too much of the screen), and going
 *   down into the text folds it to the title and the buttons (E-045).
 *   The summary, the PDF and the text share one centred column (E-047).
 *
 * The account's private notes on the document on show are one button away
 * (DocumentNotes), marked on the text, and "Añadir nota aquí" is in the
 * text's right-click menu.
 *
 * A PDF shows its pages in place on every screen (DocumentPdfViewer), with
 * no "open in a new tab" of its own here: the room goes to the document.
 */
const props = defineProps<{
  itemId: string;
  /** Every published document of the assembly, in the order of the agenda. */
  ordered: DocumentSummaryDto[];
  /** The page of an agenda item, by its id. */
  itemPath: (itemId: string) => string;
  documentPath: (document: DocumentSummaryDto) => string;
}>();

const { t } = useI18n();
const api = useApi();
const route = useRoute();
const { assembly, apiBase, onLive } = useCurrentAssembly();
const marks = useReadMarks();

const wanted = computed(() => {
  const value = route.query[ITEM_READER_QUERY];
  return typeof value === "string" && value ? value : null;
});
const position = computed(() =>
  itemReaderPosition(props.ordered, props.itemId, wanted.value),
);
const current = computed(() => position.value.current);
const here = computed(() => position.value.here);

/** The reader on a document: its item's page, with the document named. */
function readerPath(document: DocumentSummaryDto) {
  return {
    path: props.itemPath(document.agendaItemId),
    query: { [ITEM_READER_QUERY]: document.slug },
  };
}

// The document on show -------------------------------------------------------------

/** The documents fetched so far, by id. */
const loaded = shallowRef<ReadonlyMap<string, DocumentDto>>(new Map());
const failed = ref<string | null>(null);
const detail = computed(() =>
  current.value ? (loaded.value.get(current.value.id) ?? null) : null,
);

/** Requests on their way, so one document is never asked for twice at once. */
const loading = new Set<string>();
/**
 * Documents a live change touched while their request was on its way: that
 * request may have left before the change, so it is read once more when it
 * lands, never joined (REC-8).
 */
const loadAgain = new Set<string>();

async function load(id: string): Promise<void> {
  if (loading.has(id)) return;
  loading.add(id);
  failed.value = null;
  try {
    const dto = await api.get<DocumentDto>(documentApi(apiBase.value, id));
    loaded.value = new Map(loaded.value).set(id, dto);
  } catch {
    // The one on show says so, with a way to try again.
    if (current.value?.id === id && !loaded.value.has(id)) failed.value = id;
  } finally {
    loading.delete(id);
    if (loadAgain.delete(id)) {
      // The one on show is read again now, any other when next opened.
      if (current.value?.id === id) void load(id);
      else if (loaded.value.has(id)) {
        const kept = new Map(loaded.value);
        kept.delete(id);
        loaded.value = kept;
      }
    }
  }
}

onMounted(() => {
  watch(
    () => current.value?.id,
    (id) => {
      failed.value = null;
      if (id && !loaded.value.has(id)) void load(id);
    },
    { immediate: true },
  );
});

// A document that changes (affectsDocumentDto: not a vote or an answer on
// one of its amendments): the one on show is read again in place, the
// others when they are next opened.
onLive((events) => {
  // A read on its way may have left before the change: read again when it
  // lands (loadAgain).
  for (const id of loading) {
    if (affectsDocumentDto(events, id, loaded.value.get(id)?.finalVote?.id)) {
      loadAgain.add(id);
    }
  }
  const stale = [...loaded.value.entries()]
    .filter(([id, dto]) => affectsDocumentDto(events, id, dto.finalVote?.id))
    .map(([id]) => id);
  if (stale.length === 0) return;
  const shown = current.value?.id;
  const kept = new Map(loaded.value);
  for (const id of stale) if (id !== shown) kept.delete(id);
  loaded.value = kept;
  if (shown && stale.includes(shown)) void load(shown);
});

/**
 * The acta de acuerdos, never amended, reads as the version in force, which
 * «Regenerar» and its corrections replace; any other text as presented.
 */
const inForce = computed(() =>
  detail.value?.generated === AGREEMENTS_RECORD
    ? (detail.value.consolidatedVersion ?? null)
    : null,
);
const blocks = computed(
  () => (inForce.value ?? detail.value?.baseVersion)?.blocks ?? [],
);

// «pág. N» of the text shown, as the package's PDF prints it (user's
// decisions of 2026-11-21), and the page being read.
const { pages: pdfPages } = useDocumentPages(() =>
  documentPagesTarget(assembly.value?.id, detail.value),
);
const textPages = computed(() =>
  inForce.value
    ? contentPages(pdfPages.value?.consolidated, inForce.value)
    : contentPages(pdfPages.value?.base, detail.value?.baseVersion),
);
const textPage = ref<number | null>(null);
watch(
  () => detail.value?.id,
  () => {
    textPage.value = null;
  },
);

// How long each document on show is open, for the statistics: every
// document here is published.
useDocumentReading(() =>
  current.value
    ? `${documentApi(apiBase.value, current.value.id)}/reading`
    : null,
);
// Reaching the end of its text marks it read, as on its own page.
const textEnd = useTemplateRef<HTMLElement>("textEnd");
useAutoReadMark("document", () => current.value?.id, textEnd);

/**
 * Another document on show starts at its title: the hub's scroll area
 * outlives the reader (and a new item's page), so the arrows after the text
 * would leave it where the last one ended, its end in view at once (marked
 * read unread) or partway into it. Scrolled before the new end can be seen.
 * The focus goes to the title when it was on what the change took away
 * (those arrows), so the keyboard carries on from the new document's start.
 */
const articleEl = useTemplateRef<HTMLElement>("articleEl");
const titleEl = useTemplateRef<HTMLElement>("titleEl");
onMounted(() => {
  watch(
    () => current.value?.id,
    (id, old) => {
      const article = articleEl.value;
      if (!id || !article) return;
      // On arriving, only when a document was asked for (the arrows always
      // name one): a plain visit to the item keeps its own heading first.
      if (!old && !wanted.value) return;
      const box = scrollParentOf(article);
      const top = box ? box.getBoundingClientRect().top : 0;
      if (article.getBoundingClientRect().top < top) {
        article.scrollIntoView({ block: "start" });
      }
      if (!old) return;
      const active = globalThis.document.activeElement;
      if (
        !active ||
        active === globalThis.document.body ||
        article.contains(active)
      ) {
        titleEl.value?.focus({ preventScroll: true });
      }
    },
    { immediate: true, flush: "post" },
  );
});

// What the header says ---------------------------------------------------------------

const documentWindow = useDocumentWindow(
  () => current.value ?? props.ordered[0]!,
);
const amendmentsLeft = computed(() =>
  current.value
    ? (marks.index.value.amendmentsLeft.get(current.value.id) ?? 0)
    : 0,
);
const showAmendments = computed(
  () =>
    Boolean(current.value) &&
    (current.value!.amendable || current.value!.amendmentCount > 0),
);

/** May present an amendment now: the editor opens on the document's page. */
const canAmend = computed(
  () =>
    Boolean(detail.value?.can.amend) &&
    detail.value?.format === "structured" &&
    blocks.value.length > 0 &&
    !detail.value?.finalVote,
);

const textView = useTemplateRef<{
  root: HTMLElement | null;
  scrollToBlock: (blockId: string, options?: { focus?: boolean }) => void;
}>("textView");
/** The account's private notes on the document on show. */
const notes = useTemplateRef<{
  available: boolean;
  annotate: (blockId: string, span: TextSpan | null) => void;
}>("notes");
/**
 * The text's actions (AmendmentTextActions): on a touch screen the text
 * selected with a finger is kept there, and the notes' panel offers to
 * note it (M-051).
 */
const textActions = useTemplateRef<{
  touchSelection: { text: string } | null;
  noteSelection: () => void;
  forgetSelection: () => void;
}>("textActions");
const touchSelectionExcerpt = computed(() => {
  const text = textActions.value?.touchSelection?.text;
  return text ? selectionExcerpt(text) : null;
});
watch(
  () => current.value?.id,
  () => textActions.value?.forgetSelection(),
);
const headerEl = useTemplateRef<HTMLElement>("headerEl");

/**
 * The paragraph the reader has on top: the first one that reaches below the
 * document's header, which stays in view over the text on wide screens.
 */
function readingBlockId(): string | null {
  const root = textView.value?.root;
  if (!root) return null;
  const top = Math.max(headerEl.value?.getBoundingClientRect().bottom ?? 0, 0);
  for (const element of root.querySelectorAll<HTMLElement>("[data-block-id]")) {
    const box = element.getBoundingClientRect();
    if (box.height > 0 && box.bottom > top + 8) {
      return element.dataset.blockId ?? null;
    }
  }
  return null;
}

/** From the text itself: the editor at that paragraph, that text selected. */
function amendAt(blockId: string, span: TextSpan | null): void {
  if (!canAmend.value || !current.value) return;
  void navigateTo(
    amendDocumentPath(props.documentPath(current.value), blockId, span),
  );
}

/**
 * The last paragraph the reader rested on inside the text. On a phone the
 * header scrolls away with the text: going back up to it for "Presentar
 * enmienda" passes over every paragraph above, so only a scroll that rests
 * a moment (`READING_REST_MS`) counts.
 */
let lastReadBlockId: string | null = null;
watch(
  () => current.value?.id,
  () => {
    lastReadBlockId = null;
  },
);
const noteReadingPosition = useDebounceFn(() => {
  const root = textView.value?.root;
  if (!root || !scrolledIntoText(root)) return;
  lastReadBlockId = readingBlockId() ?? lastReadBlockId;
}, READING_REST_MS);
useEventListener("scroll", noteReadingPosition, {
  capture: true,
  passive: true,
});

// Folding the header while reading -------------------------------------------------

/**
 * From `sm` up the header stays over the text: going down into the text
 * folds its kind and amendments lines away, so only the title and the
 * buttons stay, and starting back up (or the article's top) unfolds them
 * (`foldOnScroll`, as on the document's page; E-045). On a phone the
 * header scrolls away with the text and never folds.
 */
const stickyHeader = useMediaQuery("(min-width: 640px)");
/** How long the fold animates (CommonCollapse), and a little more. */
const FOLD_SETTLE_MS = 350;
const fold = ref<FoldState>(UNFOLDED);
let foldSettlesAt = 0;
const headerFolded = computed(() => stickyHeader.value && fold.value.folded);
useEventListener(
  "scroll",
  (event: Event) => {
    const article = articleEl.value;
    const target = event.target;
    if (!article || !(target instanceof HTMLElement)) return;
    if (!target.contains(article)) return;
    // How far the reader is into the article: it never folds above it.
    const into =
      target.getBoundingClientRect().top - article.getBoundingClientRect().top;
    // The header changing height may move the scroll by itself at the end.
    if (performance.now() < foldSettlesAt) {
      fold.value = settleFold(fold.value, into);
      return;
    }
    const next = foldOnScroll(
      fold.value,
      into,
      target.scrollHeight - target.clientHeight,
    );
    if (next.folded !== fold.value.folded) {
      foldSettlesAt = performance.now() + FOLD_SETTLE_MS;
    }
    fold.value = next;
  },
  { capture: true, passive: true },
);
// Another document opens unfolded.
watch(
  () => current.value?.id,
  () => {
    fold.value = UNFOLDED;
  },
);

/**
 * "Presentar enmienda": the editor, at the paragraph the reader had on top,
 * or the last one they read when they went back up to the header to press
 * it (only where the header does not stay in view over the text).
 */
function amendPath(): string {
  const root = textView.value?.root ?? null;
  const header = headerEl.value;
  return amendDocumentPath(
    props.documentPath(current.value!),
    amendStartBlockId({
      selected: null,
      current: readingBlockId(),
      lastRead: lastReadBlockId,
      atHeader: Boolean(
        root &&
        header &&
        root.offsetParent !== null &&
        getComputedStyle(header).position !== "sticky" &&
        scrollsWithText(root, header) &&
        !scrolledIntoText(root),
      ),
    }),
  );
}

// Picking a document -------------------------------------------------------------------

/** Whether a tab shows a read mark: never on the member's own documents. */
function hasReadMark(id: string): boolean {
  const mark = marks.document(id);
  return mark !== null && !mark.own;
}

const asTabs = computed(() => here.value.length <= ITEM_READER_MAX_TABS);
const menuItems = computed(() =>
  here.value.map((document) => ({
    label: document.title,
    value: document.slug,
  })),
);
function pick(slug: unknown): void {
  const target = here.value.find((document) => document.slug === slug);
  if (target) void navigateTo(readerPath(target));
}
</script>

<template>
  <div v-if="current" class="space-y-3" data-testid="item-reader">
    <!-- Which document, when the item has several -->
    <nav
      v-if="here.length > 1"
      class="flex flex-wrap items-center gap-2"
      :aria-label="t('agenda.reader.label')"
      data-testid="item-reader-documents"
    >
      <template v-if="asTabs">
        <NuxtLink
          v-for="document in here"
          :key="document.id"
          :to="readerPath(document)"
          class="focus-visible:outline-primary inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
          :class="
            document.id === current.id
              ? 'border-primary bg-primary/5 text-highlighted font-medium'
              : 'border-default text-default hover:bg-elevated/60'
          "
          :aria-current="document.id === current.id ? 'page' : undefined"
        >
          <!-- Read or not; a document that takes no mark (the member's
               own, or before the marks load) shows what it is instead. -->
          <ReadMark
            v-if="hasReadMark(document.id)"
            kind="document"
            :state="marks.document(document.id)?.state"
          />
          <UIcon
            v-else
            :name="
              document.format === 'file'
                ? 'i-lucide-file-text'
                : 'i-lucide-file-pen-line'
            "
            class="text-muted size-4 shrink-0"
            aria-hidden="true"
          />
          <span class="line-clamp-1 break-words">{{ document.title }}</span>
        </NuxtLink>
      </template>
      <template v-else>
        <span class="text-default text-sm font-medium tabular-nums">
          {{
            t("readMarks.bar.position", {
              index: position.index + 1,
              total: here.length,
            })
          }}
        </span>
        <USelectMenu
          :model-value="current.slug"
          :items="menuItems"
          value-key="value"
          size="sm"
          class="max-w-full min-w-0 flex-1 sm:max-w-md"
          :search-input="false"
          :aria-label="t('agenda.reader.choose')"
          @update:model-value="pick"
        />
      </template>
    </nav>

    <article
      ref="articleEl"
      class="border-default rounded-lg border"
      :aria-labelledby="`item-reader-title-${current.id}`"
    >
      <!-- Kept in view over the document on wide screens, so marking it as
           read or amending it never needs scrolling back up. The negative
           offset is the padding of the hub's scroll area, which sticky
           positioning leaves out: without it the text would show through
           a strip above the header. -->
      <header
        ref="headerEl"
        class="border-default bg-default z-10 flex flex-col gap-3 rounded-t-lg border-b p-3 sm:sticky sm:-top-6 sm:flex-row sm:items-start sm:justify-between sm:p-4"
      >
        <div class="min-w-0">
          <h4
            :id="`item-reader-title-${current.id}`"
            ref="titleEl"
            tabindex="-1"
            class="text-highlighted font-semibold break-words focus:outline-none sm:text-lg"
          >
            <NuxtLink
              :to="documentPath(current)"
              class="focus-visible:outline-primary rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
              data-testid="item-reader-title"
            >
              {{ current.title }}
            </NuxtLink>
          </h4>
          <!-- Folded while reading (headerFolded): the title and the
               buttons stay. -->
          <CommonCollapse :open="!headerFolded">
            <div class="space-y-1.5 pt-1.5">
              <div
                class="text-muted flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"
              >
                <span>{{ t(`agenda.documentKinds.${current.kind}`) }}</span>
                <template v-if="current.reference">
                  <span aria-hidden="true">·</span>
                  <span class="tabular-nums">{{ current.reference }}</span>
                </template>
                <template v-if="current.proponent">
                  <span aria-hidden="true">·</span>
                  <DocumentPresenters :document="current" :max-others="2" />
                </template>
              </div>
              <!-- Its amendments: how many, how many left to read, the window -->
              <div
                v-if="showAmendments"
                class="text-muted flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"
                data-testid="item-reader-amendments"
              >
                <span class="inline-flex items-center gap-1">
                  <UIcon
                    name="i-lucide-message-square-diff"
                    class="size-4 shrink-0"
                    aria-hidden="true"
                  />
                  {{
                    t(
                      "agenda.document.amendments",
                      { count: current.amendmentCount },
                      current.amendmentCount,
                    )
                  }}
                </span>
                <template v-if="amendmentsLeft > 0">
                  <span aria-hidden="true">·</span>
                  <ULink
                    :to="unreadAmendmentsPath(documentPath(current))"
                    class="text-primary hover:underline"
                    data-testid="item-reader-unread"
                  >
                    {{
                      t(
                        "readMarks.amendmentsHere",
                        { count: amendmentsLeft },
                        amendmentsLeft,
                      )
                    }}
                  </ULink>
                </template>
                <template v-if="documentWindow.countdown.value">
                  <span aria-hidden="true">·</span>
                  <CommonCountdown
                    :to="documentWindow.countdown.value.at"
                    :label="documentWindow.countdown.value.label"
                    icon="i-lucide-timer"
                    :urgent-hours="48"
                    dated
                  />
                </template>
              </div>
            </div>
          </CommonCollapse>
        </div>

        <div class="flex shrink-0 flex-wrap items-center gap-2">
          <!-- The account's private notes on it -->
          <DocumentNotes
            ref="notes"
            size="sm"
            :notes-url="`${documentApi(apiBase, current.id)}/notes`"
            :blocks="blocks"
            :root="() => textView?.root ?? null"
            :selection-excerpt="touchSelectionExcerpt"
            @locate="(id) => textView?.scrollToBlock(id, { focus: true })"
            @note-selection="textActions?.noteSelection()"
          />
          <!-- Always the way to the document's page, named after what is
               there to see; and, for whoever may amend it, the editor. -->
          <UButton
            :to="documentPath(current)"
            size="sm"
            color="neutral"
            variant="outline"
            trailing-icon="i-lucide-arrow-right"
            :label="
              current.amendmentCount > 0
                ? t('agenda.reader.viewAmendments')
                : t('agenda.reader.open')
            "
            data-testid="item-reader-open"
          />
          <UButton
            v-if="canAmend"
            size="sm"
            icon="i-lucide-pencil-line"
            :label="t('workspace.cta.present')"
            data-testid="item-reader-amend"
            @click="navigateTo(amendPath())"
          />
        </div>
      </header>

      <div class="p-3 sm:p-4">
        <!-- Could not be read -->
        <UAlert
          v-if="failed === current.id"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          role="alert"
          :title="t('agenda.reader.loadError')"
          :actions="[
            {
              label: t('agenda.retry'),
              icon: 'i-lucide-refresh-ccw',
              color: 'neutral',
              variant: 'outline',
              onClick: () => {
                void load(current!.id);
              },
            },
          ]"
        />

        <CommonDocumentSkeleton v-else-if="!detail" class="max-w-3xl" />

        <template v-else>
          <p
            v-if="detail.summary"
            class="text-muted mx-auto mb-4 max-w-[52rem] text-sm whitespace-pre-line"
          >
            {{ detail.summary }}
          </p>

          <DocumentPdfViewer
            v-if="detail.format === 'file'"
            :key="detail.id"
            :url="detail.fileUrl"
            :title="detail.title"
            :description="
              kindAcceptsFile(detail.kind)
                ? undefined
                : t('workspace.text.fileDescription')
            "
            :pending-description="t('workspace.text.filePending')"
            :open-button="false"
            centered
          />

          <div
            v-else-if="blocks.length > 0"
            class="reading-measure mx-auto max-w-[52rem]"
            data-testid="item-reader-text"
          >
            <!-- A box of 52rem, centred; the text in it keeps the editor's
                 measure from its start (`reading-measure`, main.css), and a
                 table of six columns or more the whole box. -->
            <!-- For whoever may amend, a right click on the text offers
                 "Hacer enmienda aquí", which opens the document's editor. -->
            <!-- The PDF page being read, kept in view as it scrolls. -->
            <ContentPageIndicator
              :page="textPage"
              :total="pdfPages?.base?.total ?? 0"
              floating
            />
            <AmendmentTextActions
              ref="textActions"
              :amend="canAmend"
              :note="Boolean(notes?.available)"
              @amend="amendAt"
              @note="(blockId, span) => notes?.annotate(blockId, span)"
            >
              <ContentView
                ref="textView"
                :key="detail.id"
                :blocks="blocks"
                :pages="textPages"
                :bubble="false"
                @page="textPage = $event"
              />
            </AmendmentTextActions>
          </div>

          <p v-else class="text-muted text-sm">
            {{ t("workspace.text.empty") }}
          </p>
          <!-- Reaching it marks the document read (useAutoReadMark). -->
          <div :key="detail.id" ref="textEnd" aria-hidden="true" class="h-px" />
          <!-- Past the end, the way on without going back up: the reading
               bar's arrows again, in one row. -->
          <DocumentReadBar
            :document="current"
            :to="readerPath"
            compact
            trail
            :label="t('readMarks.bar.endLabel')"
            class="border-default mt-6 justify-items-center border-t pt-3"
          />
        </template>
      </div>
    </article>
  </div>
</template>
