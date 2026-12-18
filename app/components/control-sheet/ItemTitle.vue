<script setup lang="ts">
import {
  listedSheetDocuments,
  ownSheetDocument,
  type GeneralSheetRow,
  type SheetRowDocument,
} from "~/composables/control-sheet/-model";

/**
 * The title cell of an item in the control sheet's «General», for the table
 * and the cards alike (ARQ-26): the item it hangs from in the orders without
 * headings, its title (a link to its own document when the item is just
 * that document, dotted so it reads as one, M-095), «En directo», and the
 * documents under it, each with its eye («Vista previa»), «N enmiendas» and
 * «N sin responder». The card puts the number before the title (the table
 * has a column for it) and the actions of a document on a row of their own,
 * large enough for a finger (M-127).
 */
const props = defineProps<{
  row: GeneralSheetRow;
  variant: "table" | "card";
  /** An order without headings: the row names the item it hangs from. */
  flat: boolean;
  documentPath: (document: SheetRowDocument) => string;
  /** The amendments the reader sees of each document, by id. */
  amendmentCounts: ReadonlyMap<string, number>;
}>();
const emit = defineEmits<{
  /** Open this document's amendments in «Enmiendas». */
  amendments: [document: SheetRowDocument];
  /** Open the reader's own amendments of it there (UXM-13). */
  ownAmendments: [document: SheetRowDocument];
  /** Read this document in a floating window, without leaving the sheet. */
  preview: [document: SheetRowDocument];
}>();

const { t } = useI18n();

const card = computed(() => props.variant === "card");
const own = computed(() => ownSheetDocument(props.row));
const listed = computed(() => listedSheetDocuments(props.row));

/** How many amendments of the document «Enmiendas» lists, 0 if none. */
const amendmentsOf = (document: SheetRowDocument) =>
  props.amendmentCounts.get(document.id) ?? 0;

/**
 * «N sin responder» beside a document the reader presents (user's decision
 * of 2026-11-21): its amendments waiting for its presenters' answer.
 */
const awaitingOf = (document: SheetRowDocument) =>
  document.presenting ? document.awaitingAnswer : 0;

/** «Vista previa de «Title»», for the eye beside a document's title. */
const previewLabel = (document: SheetRowDocument) =>
  t("controlSheet.preview.documentAria", { title: document.title });

/** "Dentro de 14. Resoluciones", in the orders without headings. */
const parentLine = computed(() => {
  const parent = props.row.parent;
  if (!props.flat || !parent) return null;
  return t("controlSheet.filters.under", {
    parent: numberedAgendaTitle(
      parent.number,
      parent.title,
      t("agenda.unlisted.inText"),
    ),
  });
});

/** A document's title as a link: dotted, so it reads as one (M-095). */
const TITLE_LINK =
  "text-highlighted underline decoration-dotted decoration-1 underline-offset-2 hover:decoration-solid";
/** A listed document's title: in the card, a target of its own (M-092). */
const LISTED_LINK = {
  table:
    "text-muted hover:text-default text-xs underline-offset-2 hover:underline",
  card: "text-muted hover:text-default inline-flex min-h-6 items-center py-0.5 text-sm underline-offset-2 hover:underline",
} as const;
</script>

<template>
  <div>
    <p v-if="parentLine" class="text-muted text-xs">{{ parentLine }}</p>
    <p class="text-highlighted font-medium">
      <!-- Its own margin: Vue drops the line break before the link (M-094). -->
      <AgendaItemNumber v-if="card" :number="row.number" class="me-1" />
      <ULink v-if="own" :to="documentPath(own)" :class="TITLE_LINK">{{
        row.title
      }}</ULink>
      <template v-else>{{ row.title }}</template>
      <ControlSheetPreviewButton
        v-if="own && !card"
        compact
        class="ms-1 align-middle"
        :label="previewLabel(own)"
        @preview="emit('preview', own!)"
      />
      <UBadge
        v-if="row.live"
        color="primary"
        variant="subtle"
        size="md"
        class="ms-1 align-middle"
        :label="t('controlSheet.live')"
      />
    </p>
    <!-- What acts on its own document: beside the title in the table, on a
         row of its own under it in the card. -->
    <div
      v-if="own && (card || amendmentsOf(own) > 0 || awaitingOf(own) > 0)"
      :class="
        card
          ? 'mt-1 flex flex-wrap items-center gap-2'
          : 'flex flex-wrap items-baseline gap-x-2'
      "
    >
      <ControlSheetPreviewButton
        v-if="card"
        :label="previewLabel(own)"
        @preview="emit('preview', own!)"
      />
      <ControlSheetDocumentCounts
        :document="own"
        :amendments="amendmentsOf(own)"
        :awaiting="awaitingOf(own)"
        :own="own.ownAmendments"
        :compact="!card"
        @amendments="emit('amendments', own!)"
        @own-amendments="emit('ownAmendments', own!)"
      />
    </div>
    <ul
      v-if="listed.length > 0"
      :class="card ? 'mt-1 space-y-1' : 'mt-1 space-y-0.5'"
    >
      <li
        v-for="document in listed"
        :key="document.id"
        :class="card ? undefined : 'flex flex-wrap items-baseline gap-x-2'"
      >
        <ULink :to="documentPath(document)" :class="LISTED_LINK[variant]">
          {{ document.title }}
        </ULink>
        <ControlSheetPreviewButton
          v-if="!card"
          compact
          class="-my-1 self-center"
          :label="previewLabel(document)"
          @preview="emit('preview', document)"
        />
        <ControlSheetDocumentCounts
          v-if="!card"
          :document="document"
          :amendments="amendmentsOf(document)"
          :awaiting="awaitingOf(document)"
          :own="document.ownAmendments"
          compact
          @amendments="emit('amendments', document)"
          @own-amendments="emit('ownAmendments', document)"
        />
        <div v-else class="flex flex-wrap items-center gap-2">
          <ControlSheetPreviewButton
            :label="previewLabel(document)"
            @preview="emit('preview', document)"
          />
          <ControlSheetDocumentCounts
            :document="document"
            :amendments="amendmentsOf(document)"
            :awaiting="awaitingOf(document)"
            :own="document.ownAmendments"
            @amendments="emit('amendments', document)"
            @own-amendments="emit('ownAmendments', document)"
          />
        </div>
      </li>
    </ul>
  </div>
</template>
