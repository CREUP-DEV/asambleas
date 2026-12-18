<script setup lang="ts">
import type { AmendmentDto, MemberDto, MemberRef } from "~~/shared/types/api";
import {
  liveNoteMentions,
  type LiveAmendmentState,
} from "~/components/live-view/-model";
import { CONTROL_SHEET_STATE_COLORS } from "~/utils/statusColors";
import {
  DEFAULT_AMENDMENT_SORT,
  type AmendmentSortKey,
  type SheetSort,
} from "~/composables/control-sheet/-filters";
import {
  amendmentSheetKind,
  amendmentTreatedControl,
  type AmendmentSheetRow,
  type TreatedBox,
} from "~/composables/control-sheet/-model";
import {
  amendmentOwnNotes,
  type OwnSheetNotes,
} from "~/composables/control-sheet/-readers";
import { rowClickOpens } from "./-rowClick";

/**
 * «Enmiendas» of the control sheet for one document: its amendments in the
 * console's order, with who presents each («Presenta», tags with a card
 * on hover, the main author first), the answer of the document's main
 * presenter (when the reader may see it), whether it was treated (to every
 * reader, user's decision of 2026-11-19), its result and its vote. A table
 * on large screens, a card per amendment below them, only the one the width
 * calls for mounted (HOJ-4), each cell both show one component (ARQ-26:
 * ControlSheetAmendmentCode, AnswerCell, AmendmentVote…). «Tratada» only shows
 * here; the Mesa marks it in the row's panel. Each code links to the
 * amendment in its document, and the eye beside it opens it in a floating
 * window without leaving the sheet («Vista previa»). `rows` are the ones
 * the page shows, already filtered and sorted; the headers sort by their
 * column (`sort`).
 */
const props = defineProps<{
  rows: AmendmentSheetRow[];
  amendmentPath: (amendment: AmendmentDto) => string;
  /** Every member by id, for the presenters' cards (empty while loading). */
  members: ReadonlyMap<string, MemberDto>;
  /**
   * The reader edits something in a row's panel (control_sheet:edit or the
   * Mesa): the button that opens it reads «Editar» with a pencil, «Ver» with
   * an eye otherwise.
   */
  canEdit: boolean;
  /**
   * Marks the panel has on their way, by amendment id: the value the box
   * shows meanwhile.
   */
  treatedPending: Readonly<Record<string, boolean>>;
  sort: SheetSort<AmendmentSortKey>;
  /**
   * A sheet key (ControlSheetDto.can.internal): who spoke and the
   * observations. Without it those columns are not there.
   */
  internal: boolean;
  /**
   * The reader reads the presenter's answers to this document's amendments
   * (with a sheet key, once public, or as its presenter): otherwise the
   * column is not there, so no row reads «Sin responder» for an answer it
   * may not read yet.
   */
  showPositions: boolean;
  /**
   * «Mis notas» for a reader without the sheet's key to edit (user's
   * decision of 2026-11-21): the account's own notes; null when the column
   * is not there.
   */
  ownNotes?: OwnSheetNotes | null;
}>();
const emit = defineEmits<{
  open: [row: AmendmentSheetRow];
  sort: [column: AmendmentSortKey];
  /** Read this amendment in a floating window, without leaving the sheet. */
  preview: [row: AmendmentSheetRow];
}>();

/** The row's box: what is on its way first, then what the sheet says. */
function treatedOf(row: AmendmentSheetRow): TreatedBox {
  const pending = props.treatedPending[row.amendment.id];
  return pending === undefined
    ? { treated: amendmentTreatedControl(row).treated, saving: false }
    : { treated: pending, saving: true };
}

const { t } = useI18n();

/** The main author first, then the rest by acronym. */
/** «De forma» or «De contenido» (every other kind, CONTENT_AMENDMENT_KINDS). */
const kindOf = amendmentSheetKind;

/**
 * «Tipo» in grey, so it does not read as a council's blue tag: content
 * filled, "de forma" outlined.
 */
const KIND_BADGES = {
  content: { color: "neutral", variant: "subtle" },
  formal: { color: "neutral", variant: "outline" },
} as const;

/**
 * «Pendiente» as in «General», in amber; «Decaído» then in grey, so the
 * two never look alike (CONTROL_SHEET_OVERRIDES).
 */
function stateBadge(state: LiveAmendmentState) {
  return {
    color: CONTROL_SHEET_STATE_COLORS[state],
    variant: "subtle",
  } as const;
}

/** The main author, then the rest by acronym (shown as «+N»). */
function authorsOf(amendment: AmendmentDto): {
  main: MemberRef[];
  others: MemberRef[];
} {
  const main =
    amendment.authors.find((author) => author.id === amendment.mainAuthorId) ??
    amendment.authors[0];
  return {
    main: main ? [main] : [],
    others: amendment.authors
      .filter((author) => author.id !== main?.id)
      .sort((a, b) => a.acronym.localeCompare(b.acronym)),
  };
}

/**
 * Each row's authors, worked out once per list (HOJ-4): a render that does
 * not change the rows (a box on its way) keeps the same arrays, so the
 * tags are not patched again.
 */
const authorsByRow = computed(
  () =>
    new Map(
      props.rows.map((row) => [row.amendment.id, authorsOf(row.amendment)]),
    ),
);

/**
 * Only the view the width calls for is mounted (HOJ-4): the table from lg,
 * the cards below it.
 */
const wide = useMediaQuery("(min-width: 1024px)");

const openIcon = computed(() =>
  props.canEdit ? "i-lucide-square-pen" : "i-lucide-eye",
);
const openButton = computed(() =>
  props.canEdit
    ? t("controlSheet.edit.button")
    : t("controlSheet.columns.open"),
);
/** «Editar la enmienda UGR1», or «Ver…» for whoever only reads. */
function openLabel(amendment: AmendmentDto): string {
  return t(
    props.canEdit
      ? "controlSheet.edit.amendment"
      : "controlSheet.open.amendment",
    { code: codeOf(amendment) },
  );
}

/**
 * The button that opens the row: «Responder» on one waiting for the
 * reader's answer as its document's presenter (user's decision of
 * 2026-11-21), «Editar» or «Ver» otherwise.
 */
function openButtonOf(row: AmendmentSheetRow) {
  if (row.awaitsAnswer) {
    return {
      icon: "i-lucide-reply",
      label: t("controlSheet.answer.button"),
      aria: t("controlSheet.answer.amendment", {
        code: codeOf(row.amendment),
      }),
    };
  }
  return {
    icon: openIcon.value,
    label: openButton.value,
    aria: openLabel(row.amendment),
  };
}

/** «Mis notas» of the row, when the column is there. */
const notesOf = (row: AmendmentSheetRow) =>
  props.ownNotes ? amendmentOwnNotes(row.amendment.id, props.ownNotes) : [];

function codeOf(amendment: AmendmentDto): string {
  return amendment.code ?? t("amendment.unnumberedLabel");
}

const count = computed(() => props.rows.length);

const ALL_COLUMNS: { key: AmendmentSortKey; label: string; class: string }[] = [
  { key: "code", label: "controlSheet.columns.code", class: "w-32" },
  {
    key: "authors",
    label: "controlSheet.columns.authors",
    class: "w-32 text-center",
  },
  {
    key: "kind",
    label: "controlSheet.columns.kind",
    class: "w-32 text-center",
  },
  {
    key: "position",
    label: "controlSheet.columns.position",
    class: "w-44 text-center",
  },
  {
    key: "treated",
    label: "controlSheet.columns.treatedAmendment",
    class: "w-28 text-center",
  },
  {
    key: "result",
    label: "controlSheet.columns.result",
    class: "min-w-48 text-center",
  },
  { key: "vote", label: "controlSheet.columns.vote", class: "w-56" },
  { key: "speakers", label: "controlSheet.columns.speakers", class: "w-44" },
];
/** Columns only a sheet key reads. */
const INTERNAL_COLUMNS: ReadonlySet<AmendmentSortKey> = new Set(["speakers"]);
const columns = computed(() =>
  ALL_COLUMNS.filter(
    (column) =>
      (props.internal || !INTERNAL_COLUMNS.has(column.key)) &&
      (props.showPositions || column.key !== "position"),
  ),
);
/** «Observaciones» or «Mis notas» closes the table, when either is there. */
const notesColumn = computed(() => props.internal || !!props.ownNotes);

/**
 * A click anywhere in a row opens its panel, as its button beside the code
 * does (E-086: at the end it fell out of view on a laptop), unless it lands
 * on a link, a button or a popover's trigger, or ends a selection.
 */
function openFromRow(event: MouseEvent, row: AmendmentSheetRow): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!rowClickOpens(target, window.getSelection()?.toString() ?? "")) return;
  emit("open", row);
}
</script>

<template>
  <div>
    <!-- Positioned, so the sr-only texts of its cells stay inside the box
         that scrolls sideways and never widen the page (E-087). -->
    <div
      v-if="wide"
      class="border-default relative overflow-x-auto rounded-lg border"
    >
      <table
        :class="[
          'w-full text-left text-sm',
          internal ? 'min-w-[72rem]' : 'min-w-[59rem]',
        ]"
      >
        <caption class="sr-only">
          {{ t("controlSheet.tabs.amendments") }}
        </caption>
        <thead class="bg-elevated/50 text-muted text-xs">
          <tr>
            <ControlSheetSortHeader
              v-for="column in columns"
              :key="column.key"
              :class="column.class"
              :label="t(column.label)"
              :column="column.key"
              :sort="sort"
              :fallback="DEFAULT_AMENDMENT_SORT"
              @sort="(key: AmendmentSortKey) => emit('sort', key)"
            />
            <th v-if="internal" scope="col" class="w-56 px-3 py-2 font-medium">
              {{ t("controlSheet.columns.observations") }}
            </th>
            <th
              v-else-if="ownNotes"
              scope="col"
              class="w-48 px-3 py-2 font-medium"
            >
              {{ t("notes.title") }}
            </th>
          </tr>
        </thead>
        <tbody class="divide-default divide-y">
          <tr
            v-for="row in rows"
            :key="row.amendment.id"
            :aria-current="row.live ? 'true' : undefined"
            :class="[
              'hover:bg-elevated/40 cursor-pointer align-top',
              row.live ? 'ring-primary ring-2 ring-inset' : '',
            ]"
            :data-sheet-row="row.amendment.id"
            @click="openFromRow($event, row)"
          >
            <th scope="row" class="px-3 py-2 font-medium">
              <!-- The way into the row's panel sits by its code, in view at
                   any width: the pencil or the eye first, or «Responder»
                   under the code on one waiting for the reader's answer as
                   its presenter. The rest of the row opens it too. -->
              <span class="inline-flex items-center gap-1">
                <UTooltip v-if="!row.awaitsAnswer" :text="openButton">
                  <UButton
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    :icon="openIcon"
                    class="-my-1 shrink-0"
                    :aria-label="openLabel(row.amendment)"
                    @click="emit('open', row)"
                  />
                </UTooltip>
                <ControlSheetAmendmentCode
                  :to="amendmentPath(row.amendment)"
                  :code="codeOf(row.amendment)"
                  @preview="emit('preview', row)"
                />
              </span>
              <UButton
                v-if="row.awaitsAnswer"
                color="primary"
                variant="soft"
                size="xs"
                :icon="openButtonOf(row).icon"
                :label="openButtonOf(row).label"
                class="mt-1 flex w-fit"
                :aria-label="openButtonOf(row).aria"
                @click="emit('open', row)"
              />
            </th>
            <td class="px-3 py-2">
              <ControlSheetMemberTags
                v-bind="authorsByRow.get(row.amendment.id)!"
                :members="members"
                :label="t('controlSheet.columns.authors')"
                :others-title="t('controlSheet.otherAuthors')"
                class="justify-center"
              />
            </td>
            <td class="px-3 py-2 text-center">
              <UBadge
                v-bind="KIND_BADGES[kindOf(row.amendment)]"
                size="md"
                class="whitespace-nowrap"
                :label="t(`controlSheet.kind.${kindOf(row.amendment)}`)"
              />
            </td>
            <td v-if="showPositions" class="px-3 py-2 text-center">
              <ControlSheetAnswerCell :row="row" />
            </td>
            <td class="px-3 py-2 text-center">
              <ControlSheetTreated
                v-bind="treatedOf(row)"
                :label="
                  t('controlSheet.treated.amendment', {
                    code: codeOf(row.amendment),
                  })
                "
              />
            </td>
            <td class="space-y-1 px-3 py-2 text-center">
              <UBadge
                v-bind="stateBadge(row.state)"
                size="md"
                class="whitespace-nowrap"
                :label="t(`liveView.state.${row.state}.label`)"
              />
              <p v-if="row.note" class="text-muted text-xs">
                <AmendmentLinkedText
                  :text="t(row.note.key, row.note.params ?? {})"
                  :ids="liveNoteMentions(row.amendment)"
                />
              </p>
            </td>
            <td class="px-3 py-2">
              <ControlSheetAmendmentVote :amendment="row.amendment" />
            </td>
            <td v-if="internal" class="px-3 py-2">
              <ControlSheetSpeakers
                :speakers="row.speakers"
                :members="members"
              />
            </td>
            <td v-if="notesColumn" class="space-y-2 px-3 py-2">
              <p
                v-if="internal && row.sheet?.observations"
                class="text-default line-clamp-3 text-sm whitespace-pre-line"
              >
                {{ row.sheet.observations }}
              </p>
              <template v-else-if="internal">
                <!-- Nothing written: the cell stays empty, said only to
                     screen readers. -->
                <span class="sr-only">{{
                  t("controlSheet.noObservations")
                }}</span>
              </template>
              <ControlSheetOwnNotes
                v-if="ownNotes"
                :lines="notesOf(row)"
                :clamp="internal ? 2 : 3"
              />
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <ul v-else class="space-y-2">
      <li
        v-for="row in rows"
        :key="row.amendment.id"
        :aria-current="row.live ? 'true' : undefined"
        :data-sheet-row="row.amendment.id"
      >
        <UCard
          :ui="{ body: 'space-y-3 p-3 sm:p-4' }"
          :class="row.live ? 'ring-primary ring-2' : ''"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="inline-flex items-center gap-1">
              <ControlSheetAmendmentCode
                :to="amendmentPath(row.amendment)"
                :code="codeOf(row.amendment)"
                emphasis
                @preview="emit('preview', row)"
              />
            </span>
            <UBadge
              v-bind="stateBadge(row.state)"
              size="md"
              :label="t(`liveView.state.${row.state}.label`)"
            />
          </div>
          <p v-if="row.note" class="text-muted text-xs">
            <AmendmentLinkedText
              :text="t(row.note.key, row.note.params ?? {})"
              :ids="liveNoteMentions(row.amendment)"
            />
          </p>
          <dl class="grid grid-cols-2 gap-2">
            <div>
              <dt class="text-muted text-xs">
                {{ t("controlSheet.columns.authors") }}
              </dt>
              <dd>
                <ControlSheetMemberTags
                  v-bind="authorsByRow.get(row.amendment.id)!"
                  :members="members"
                  :label="t('controlSheet.columns.authors')"
                  :others-title="t('controlSheet.otherAuthors')"
                />
              </dd>
            </div>
            <div>
              <dt class="text-muted text-xs">
                {{ t("controlSheet.columns.kind") }}
              </dt>
              <dd>
                <UBadge
                  v-bind="KIND_BADGES[kindOf(row.amendment)]"
                  size="md"
                  :label="t(`controlSheet.kind.${kindOf(row.amendment)}`)"
                />
              </dd>
            </div>
            <!-- The whole width: an answer («Propone una transaccional»)
                 does not fit half a phone's card. -->
            <div v-if="showPositions" class="col-span-2">
              <dt class="text-muted text-xs">
                {{ t("controlSheet.columns.position") }}
              </dt>
              <dd>
                <ControlSheetAnswerCell :row="row" />
              </dd>
            </div>
            <div>
              <dt class="text-muted text-xs">
                {{ t("controlSheet.columns.treatedAmendment") }}
              </dt>
              <dd>
                <ControlSheetTreated
                  v-bind="treatedOf(row)"
                  :label="
                    t('controlSheet.treated.amendment', {
                      code: codeOf(row.amendment),
                    })
                  "
                />
              </dd>
            </div>
            <div class="col-span-2">
              <dt class="text-muted text-xs">
                {{ t("controlSheet.columns.vote") }}
              </dt>
              <dd>
                <ControlSheetAmendmentVote :amendment="row.amendment" />
              </dd>
            </div>
            <div v-if="internal && row.speakers.length > 0" class="col-span-2">
              <dt class="text-muted text-xs">
                {{ t("controlSheet.columns.speakers") }}
              </dt>
              <dd>
                <ControlSheetSpeakers
                  :speakers="row.speakers"
                  :members="members"
                />
              </dd>
            </div>
            <div v-if="internal && row.sheet?.observations" class="col-span-2">
              <dt class="text-muted text-xs">
                {{ t("controlSheet.columns.observations") }}
              </dt>
              <dd class="text-default line-clamp-4 text-sm whitespace-pre-line">
                {{ row.sheet.observations }}
              </dd>
            </div>
            <div v-if="ownNotes && notesOf(row).length > 0" class="col-span-2">
              <dt class="text-muted text-xs">
                {{ t("notes.title") }}
              </dt>
              <dd>
                <ControlSheetOwnNotes :lines="notesOf(row)" :clamp="4" />
              </dd>
            </div>
          </dl>
          <UButton
            :color="row.awaitsAnswer ? 'primary' : 'neutral'"
            :variant="row.awaitsAnswer ? 'soft' : 'outline'"
            size="sm"
            :icon="openButtonOf(row).icon"
            :label="openButtonOf(row).label"
            :aria-label="openButtonOf(row).aria"
            @click="emit('open', row)"
          />
        </UCard>
      </li>
    </ul>
    <p class="sr-only">
      {{ t("controlSheet.amendmentCount", { count }, count) }}
    </p>
  </div>
</template>
