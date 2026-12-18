<script setup lang="ts">
import type { RouteLocationRaw } from "vue-router";
import type { DocumentSummaryDto } from "~~/shared/types/api";
import { readNeighbours } from "~~/shared/utils/readMarks";
import { documentPagePath } from "~/composables/document/documentLinks";

/**
 * Reading the documentation one document after another: where this document
 * sits among the published ones, in the order of the agenda, with the ones
 * before and after it, what is left to read (which opens the next one with
 * something left) and its read mark (reading it to its end marks it read;
 * the button takes that back). It stands above the document's
 * title, and its compact variant comes again after the text (the
 * document's page and the item reader), named apart (`label`) and with the
 * next one's title beside its arrows (`trail`), so going through every
 * document never needs the lists. The page
 * of an agenda item shows it over its reader, and there the documents open
 * in that reader (`to`) instead of on their own page.
 *
 * Only for a published document. The way through comes from the agenda,
 * which the server already renders, so the bar takes its place at once:
 * what needs the read marks (what is left and the mark) holds a placeholder
 * of the same size until they arrive, and the page never moves when they do.
 * If their read fails, those places stay empty.
 *
 * Below md it is one row a finger's height tall (M-025), so a phone shows
 * text on its first screen: the arrows at the ends, the position over one
 * small line (this document's note when it has one, else what is left; cut
 * short, read whole by screen readers) and the mark as an icon whose name
 * stays for screen readers. From md, one row with every word. Where an arrow leads is in its name and in a tooltip, and
 * from xl beside it.
 */
const props = withDefaults(
  defineProps<{
    document: Pick<DocumentSummaryDto, "id" | "status">;
    /** Where another document opens; its own page when left out. */
    to?: (document: DocumentSummaryDto) => RouteLocationRaw;
    /**
     * Only the way through: the documents before and after it and its
     * position, for the folded header of a document being read.
     */
    compact?: boolean;
    /** Folded away, animated (CommonCollapse): its height, or compact its width. */
    hidden?: boolean;
    /**
     * The landmark's name, when the page holds another reading bar (the one
     * after the text), so the two are told apart.
     */
    label?: string;
    /**
     * With `compact`: the next document's title beside the arrows, muted and
     * wrapping, so on a touch screen, with no tooltip, the way on is named.
     */
    trail?: boolean;
  }>(),
  {
    to: undefined,
    compact: false,
    hidden: false,
    label: undefined,
    trail: false,
  },
);

const { t } = useI18n();
const { sectionPath } = useCurrentAssembly();
const marks = useReadMarks();
const { data: agenda } = useAssemblyAgenda();

/** The read marks are in (they are fetched in the browser only). */
const loaded = computed(() => marks.marks.value !== null);
/**
 * Their first read failed: nothing is on its way, so the bar keeps the way
 * through and leaves out what needs them instead of a placeholder that
 * never ends. They fill in if a later read brings them.
 */
const waiting = computed(() => !loaded.value && !marks.failed.value);

/**
 * The published documents, in the order the agenda reads: the ones that
 * take a mark once the marks are in, the agenda's published ones before.
 */
const ordered = computed(() =>
  documentsInAgendaOrder(
    buildAgendaTree(agenda.value?.items ?? []),
    agenda.value?.documents ?? [],
  ).filter((document) =>
    loaded.value
      ? marks.document(document.id) !== null
      : document.status === "published",
  ),
);

const position = computed(() =>
  readNeighbours(ordered.value, props.document.id, marks.index.value),
);
const mark = computed(() => marks.document(props.document.id));

const shown = computed(
  () =>
    position.value.index >= 0 &&
    (loaded.value
      ? mark.value !== null
      : props.document.status === "published"),
);

const pathOf = (document: DocumentSummaryDto): RouteLocationRaw =>
  props.to
    ? props.to(document)
    : documentPagePath(sectionPath(), document.slug);

/** "Anterior: <title>", or only "Anterior" when there is none. */
const previousLabel = computed(() =>
  position.value.previous
    ? t("readMarks.bar.previousTo", { title: position.value.previous.title })
    : t("common.previous"),
);
const nextLabel = computed(() =>
  position.value.next
    ? t("readMarks.bar.nextTo", { title: position.value.next.title })
    : t("common.next"),
);

/** "3 documentos y 2 enmiendas", what is left in the whole assembly. */
const left = useReadLeftText(() => marks.progress.value);

/** Amendments to this document still to read. */
const amendmentsHere = computed(
  () => marks.index.value.amendmentsLeft.get(props.document.id) ?? 0,
);

/** What the bar says about this document, before what is left. */
const note = computed<"changed" | "amendments" | null>(() => {
  if (mark.value?.state === "changed" && !mark.value.own) return "changed";
  return amendmentsHere.value > 0 ? "amendments" : null;
});
</script>

<template>
  <CommonCollapse v-if="shown" :open="!hidden" :axis="compact ? 'x' : 'y'">
    <nav
      v-if="compact"
      class="flex items-center gap-0.5 text-sm"
      :class="trail ? 'min-w-0' : 'shrink-0'"
      :aria-label="label ?? t('readMarks.bar.label')"
      data-testid="document-read-bar"
    >
      <!-- A finger's target on a phone (the bar after the text); the folded
           header only shows it from lg. -->
      <UTooltip :text="previousLabel" :disabled="!position.previous">
        <UButton
          icon="i-lucide-chevron-left"
          color="neutral"
          variant="ghost"
          size="sm"
          rel="prev"
          class="max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center"
          :to="position.previous ? pathOf(position.previous) : undefined"
          :disabled="!position.previous"
          :aria-label="previousLabel"
          data-testid="read-bar-previous"
        />
      </UTooltip>
      <span class="text-muted px-1 whitespace-nowrap tabular-nums">
        {{
          t("readMarks.bar.position", {
            index: position.index + 1,
            total: position.total,
          })
        }}
      </span>
      <UTooltip :text="nextLabel" :disabled="!position.next">
        <UButton
          icon="i-lucide-chevron-right"
          color="neutral"
          variant="ghost"
          size="sm"
          rel="next"
          class="max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center"
          :to="position.next ? pathOf(position.next) : undefined"
          :disabled="!position.next"
          :aria-label="nextLabel"
          data-testid="read-bar-next"
        />
      </UTooltip>
      <!-- The arrow's name already says it: a wider target for the eye and
           the finger, out of the tab order and of what is read aloud. -->
      <ULink
        v-if="trail && position.next"
        :to="pathOf(position.next)"
        class="text-muted hover:text-default min-w-0 ps-1 text-start text-sm break-words"
        tabindex="-1"
        aria-hidden="true"
        data-testid="read-bar-trail"
        >{{ position.next.title }}</ULink
      >
    </nav>
    <nav
      v-else
      class="border-default bg-elevated/40 grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-1 gap-y-0 rounded-lg border p-1.5 text-sm md:grid-cols-[auto_auto_minmax(0,1fr)_auto_auto] md:gap-x-3 md:px-2"
      :aria-label="label ?? t('readMarks.bar.label')"
      data-testid="document-read-bar"
    >
      <!-- Below md, one row: ‹ | position over one line of note or what is
           left | mark (icon) | ›; the arrows set its height, whatever the marks
           say. From md: ‹ | position | what is left | mark | ›. From xl each
           arrow also shows where it leads, muted and cut short; its name
           already says it, so that title is not read twice. -->
      <UTooltip :text="previousLabel" :disabled="!position.previous">
        <UButton
          icon="i-lucide-chevron-left"
          color="neutral"
          variant="ghost"
          size="sm"
          rel="prev"
          class="col-start-1 row-span-2 row-start-1 min-h-11 min-w-11 justify-center md:row-span-1 md:min-h-0 md:min-w-0"
          :to="position.previous ? pathOf(position.previous) : undefined"
          :disabled="!position.previous"
          :aria-label="previousLabel"
          data-testid="read-bar-previous"
        >
          <span class="hidden xl:inline">{{ t("common.previous") }}</span>
          <span
            v-if="position.previous"
            class="text-muted hidden max-w-[16ch] truncate font-normal xl:block"
            aria-hidden="true"
            >{{ position.previous.title }}</span
          >
        </UButton>
      </UTooltip>

      <span
        class="text-default col-start-2 row-start-1 min-w-0 self-end truncate text-center font-medium tabular-nums md:self-auto md:text-start"
      >
        {{
          t("readMarks.bar.position", {
            index: position.index + 1,
            total: position.total,
          })
        }}
      </span>

      <!-- Each «·» goes with the words after it, never alone at a line's end;
           the first one only from md, where the position stands before it.
           Below md one small line, cut short, that says one thing: this
           document's note when it has one, else what is left; it keeps the
           placeholder's height, so the page never moves when the marks
           arrive. -->
      <div
        class="text-muted col-start-2 row-start-2 min-w-0 self-start truncate text-center max-md:min-h-4 max-md:text-xs md:col-start-3 md:row-start-1 md:self-auto md:overflow-visible md:text-start md:whitespace-normal"
      >
        <USkeleton
          v-if="waiting"
          aria-hidden="true"
          class="mx-auto my-0.5 h-3 w-72 max-w-full md:mx-0 md:h-4"
        />
        <template v-else-if="loaded">
          <span
            v-if="note === 'changed'"
            class="text-default"
            data-testid="read-bar-changed"
          >
            <span aria-hidden="true" class="max-md:hidden">·&nbsp;</span>
            <UIcon
              name="i-lucide-refresh-cw"
              class="text-warning me-1 inline-block size-4 align-[-0.1875em] max-md:size-3.5"
              aria-hidden="true"
            />{{ t("readMarks.changedNote.document") }}
          </span>
          <span
            v-else-if="note === 'amendments'"
            data-testid="read-bar-amendments"
          >
            <span aria-hidden="true" class="max-md:hidden">·&nbsp;</span
            >{{
              t(
                "readMarks.amendmentsHere",
                { count: amendmentsHere },
                amendmentsHere,
              )
            }}
          </span>
          <span v-if="left" :class="{ 'max-md:hidden': note }"
            >{{ " "
            }}<span aria-hidden="true" class="max-md:hidden">·&nbsp;</span
            ><UTooltip
              v-if="position.nextLeft"
              :text="
                t('readMarks.bar.nextLeft', { title: position.nextLeft.title })
              "
            >
              <ULink
                :to="pathOf(position.nextLeft)"
                class="text-primary hover:underline"
                data-testid="read-bar-left"
                >{{ t("readMarks.bar.left", { items: left }) }}</ULink
              >
            </UTooltip>
            <span v-else data-testid="read-bar-left">{{
              t("readMarks.bar.left", { items: left })
            }}</span>
          </span>
          <span
            v-else
            :class="{ 'max-md:hidden': note }"
            data-testid="read-bar-done"
            >{{ " "
            }}<span aria-hidden="true" class="max-md:hidden">·&nbsp;</span
            ><UIcon
              name="i-lucide-check-check"
              class="text-success me-1 inline-block size-4 align-[-0.1875em] max-md:size-3.5"
              aria-hidden="true"
            />{{ t("readMarks.allRead") }}
          </span>
        </template>
      </div>

      <div
        class="col-start-3 row-span-2 row-start-1 flex md:col-start-4 md:row-span-1 md:justify-self-end"
      >
        <ReadToggle
          v-if="loaded"
          :id="document.id"
          kind="document"
          icon-below-md
        />
        <USkeleton
          v-else-if="waiting"
          aria-hidden="true"
          class="size-11 md:h-7 md:w-36"
        />
      </div>

      <UTooltip :text="nextLabel" :disabled="!position.next">
        <UButton
          trailing-icon="i-lucide-chevron-right"
          color="neutral"
          variant="ghost"
          size="sm"
          rel="next"
          class="col-start-4 row-span-2 row-start-1 min-h-11 min-w-11 justify-center md:col-start-5 md:row-span-1 md:min-h-0 md:min-w-0"
          :to="position.next ? pathOf(position.next) : undefined"
          :disabled="!position.next"
          :aria-label="nextLabel"
          data-testid="read-bar-next"
        >
          <span
            v-if="position.next"
            class="text-muted hidden max-w-[16ch] truncate font-normal xl:block"
            aria-hidden="true"
            >{{ position.next.title }}</span
          >
          <span class="hidden xl:inline">{{ t("common.next") }}</span>
        </UButton>
      </UTooltip>
    </nav>
  </CommonCollapse>
</template>
