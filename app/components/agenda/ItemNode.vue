<script lang="ts">
import type { AgendaItemDto } from "~~/shared/types/api";
import type { AgendaMove, AgendaTreeNode } from "~/utils/agendaTree";
import {
  agendaItemAnchor,
  agendaItemPath,
} from "~/composables/document/agendaReturn";
import { memberSubmissionKinds } from "~/composables/document/documentKinds";
import {
  AGENDA_TREE_CONTEXT,
  useAgendaTree,
  type AgendaTreeContext,
} from "~/composables/agenda/useAgendaTree";

/**
 * Transitional (ARQ-13): the tree's context lives in
 * `~/composables/agenda/useAgendaTree` (`provideAgendaTree`,
 * `useAgendaTree`); these re-exports stay only for branches written before
 * the move.
 */
export { AGENDA_TREE_CONTEXT, type AgendaTreeContext };

/** DOM id of an item's heading (focus target and anchor). */
export { agendaItemAnchor };

/** DOM id of the list of an item's sub-items (what its fold button controls). */
export function agendaChildrenId(itemId: string): string {
  return `agenda-children-${itemId}`;
}
</script>

<script setup lang="ts">
/**
 * One agenda item with its documents and its sub-items, rendered recursively
 * as nested ordered lists. By default it shows only the numbered title, the
 * description, the documents (compact rows) and, for members, "Presentar
 * documento". An item with sub-items has a button that shows or hides them.
 * The title of an item opens its own page (orden-del-dia/[item]).
 * An item whose only document is called the same shows one row: its title
 * opens the document and carries its status and amendment count
 * (mergedAgendaDocument), with a small link to the item's page when it has
 * sub-items, and the whole card opens it (E-027). Sub-items with none of
 * their own are rows of one list rather than cards (`row`, E-035). The
 * editing controls (move, «Mover a…», one «Mover» menu on a phone; add
 * document; and the item's actions, «Editar» and «Más»:
 * AgendaItemManageBar) appear only
 * while the page is in organize mode, which shows every item unfolded and item
 * and document apart, and says what members present under each item and,
 * to managers, which items are voted by themselves ("Se vota el punto").
 * An item that is not in the agenda for everyone yet (`unlisted`) shows a
 * neutral mark where its number would be (AgendaItemNumber) and its labels
 * say so instead of a number; everything else works the same. One whose
 * document was withdrawn after it was published (`withdrawn`) keeps its
 * number and title, with the quiet mark «Retirado» (AgendaWithdrawnMark).
 */
defineOptions({ name: "AgendaItemNode" });

const props = defineProps<{
  node: AgendaTreeNode<AgendaItemDto>;
  /**
   * A sub-item without sub-items of its own, among siblings that have none
   * either, outside organize mode: one row of its parent's list instead of
   * a card of its own (E-035).
   */
  row?: boolean;
}>();

const { t } = useI18n();

const ctx = useAgendaTree();

const item = computed(() => props.node.item);
const busy = computed(() => ctx.busyId.value === item.value.id);
const documents = computed(() => ctx.documentsFor(item.value.id));
const headingLevel = computed(() => (props.node.depth === 0 ? "h3" : "h4"));

/** The item's own page: its title leads there. */
const { sectionPath } = useCurrentAssembly();
const itemPath = computed(() => agendaItemPath(sectionPath(), item.value));

const MOVES: { move: AgendaMove; icon: string }[] = [
  { move: "up", icon: "i-lucide-arrow-up" },
  { move: "down", icon: "i-lucide-arrow-down" },
  { move: "outdent", icon: "i-lucide-indent-decrease" },
  { move: "indent", icon: "i-lucide-indent-increase" },
];

/**
 * «Mover a…» (UXS-13): the item anywhere in one move, in a dialog of the
 * page, instead of a press per step.
 */
const MOVE_TO_ICON = "i-lucide-corner-down-right";

/**
 * What stands for the number in the labels about the item: the number, or
 * the words for an item that has none (not in the agenda for everyone yet).
 */
const numberText = computed(() =>
  agendaNumberInText(props.node.number, t("agenda.unlisted.inText")),
);

const moveLabel = (move: AgendaMove) =>
  t(`agenda.move.${move}`, {
    number: numberText.value,
    title: item.value.title,
  });

/**
 * On a phone the four moves go in one «Mover» menu, each with its name:
 * four small buttons side by side moved the wrong item at the first touch
 * (M-029).
 */
const moveMenuItems = computed(() => {
  const steps = MOVES.map((entry) => ({
    label: t(`agenda.move.${entry.move}Short`),
    icon: entry.icon,
    disabled: !ctx.canMove(item.value.id, entry.move),
    onSelect: () => ctx.move(item.value.id, entry.move),
  }));
  const moveTo = ctx.moveTo;
  return moveTo
    ? [
        steps,
        [
          {
            label: t("agenda.move.to"),
            icon: MOVE_TO_ICON,
            disabled: !canMoveTo.value,
            onSelect: () => moveTo(item.value.id),
          },
        ],
      ]
    : [steps];
});

const canMoveTo = computed(() => ctx.canMoveTo?.(item.value.id) ?? true);

const organizing = computed(() => ctx.organizing.value);
const showItemControls = computed(() => organizing.value && ctx.manage.value);
const showAddDocument = computed(
  () => organizing.value && ctx.canCreateDocument.value,
);

/** The only document, shown in the item's own row when called the same. */
const merged = computed(() =>
  organizing.value
    ? null
    : mergedAgendaDocument(item.value.title, documents.value),
);

// Folding: organize mode shows the whole tree and has no fold buttons.
const childCount = computed(() => props.node.children.length);
const foldable = computed(() => childCount.value > 0 && !organizing.value);
const collapsed = computed(
  () => foldable.value && ctx.isCollapsed(item.value.id),
);
const foldLabel = computed(() =>
  t(
    collapsed.value ? "agenda.fold.show" : "agenda.fold.hide",
    { count: childCount.value },
    childCount.value,
  ),
);

/**
 * A member may present a document here right now: the item takes a kind
 * their member may present (a sectorial, never an internal motion) whose
 * deadline has not passed (a candidacy until `candidacies_close`).
 */
const { member } = useMe();
const showMemberSubmit = computed(
  () =>
    !organizing.value &&
    memberSubmissionKinds(item.value, member.value?.kind).some(ctx.kindOpen) &&
    !ctx.canCreateDocument.value &&
    ctx.canSubmitDocument.value,
);

/**
 * Organize mode: what members present under the item, in words. It is
 * changed in the item form ("Editar").
 */
const containerLabel = computed(() => {
  if (!item.value.acceptsSubmissions) return null;
  const kinds = item.value.submissionKinds;
  return kinds.length === 0
    ? t("agenda.container.takesAll")
    : t("agenda.container.takesKinds", {
        kinds: kinds
          .map((kind) => t(`agenda.documentKinds.${kind}`))
          .join(", "),
      });
});

/**
 * Sub-items shown as rows of one list (E-035): only when none of them has
 * sub-items of its own, and never in organize mode, which keeps a card per
 * item for its controls.
 */
const childRows = computed(
  () =>
    !organizing.value &&
    props.node.children.length > 0 &&
    props.node.children.every((child) => child.children.length === 0),
);
</script>

<template>
  <li :class="{ 'space-y-3': !row }" :data-agenda-item="item.id">
    <!-- With its only document merged in, the whole card (or row) opens it,
         like a document row: the title's link covers it, and what has its
         own action stays above (E-027). -->
    <div
      :class="[
        row
          ? 'px-3 py-2.5 sm:px-4'
          : 'border-default bg-default rounded-lg border p-3 sm:p-4',
        merged && 'hover:bg-elevated/50 focus-within:bg-elevated/50 relative',
        busy && 'ring-primary/40 ring-2',
        busy && row && 'ring-inset',
      ]"
      :aria-busy="busy || undefined"
    >
      <!-- The title keeps 14rem: below that, what follows it wraps under it -->
      <div class="flex flex-wrap items-start gap-x-3 gap-y-2">
        <component
          :is="headingLevel"
          :id="agendaItemAnchor(item.id)"
          tabindex="-1"
          class="text-highlighted min-w-0 flex-[1_1_14rem] scroll-mt-24 font-semibold focus-visible:outline-none"
          :class="
            node.depth === 0 ? 'text-base sm:text-lg' : 'text-sm sm:text-base'
          "
        >
          <AgendaItemNumber :number="node.number" class="text-primary me-2" />
          <NuxtLink
            v-if="merged"
            :to="ctx.documentPath(merged)"
            class="focus-visible:outline-primary rounded-sm break-words after:absolute after:inset-0 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
            :class="{ 'after:rounded-lg': !row }"
            data-testid="agenda-merged-document"
          >
            {{ item.title }}
          </NuxtLink>
          <NuxtLink
            v-else
            :to="itemPath"
            class="focus-visible:outline-primary rounded-sm break-words hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
            data-testid="agenda-item-link"
          >
            {{ item.title }}
          </NuxtLink>
          <!-- Merged, the document's own badges already say it -->
          <AgendaWithdrawnMark v-if="item.withdrawn && !merged" />
        </component>

        <!-- The title opens the document: the item's page, for its sub-items -->
        <UButton
          v-if="merged && childCount > 0"
          :to="itemPath"
          color="neutral"
          variant="link"
          size="xs"
          class="relative z-[1] px-0"
          trailing-icon="i-lucide-arrow-right"
          :label="t('agenda.item.open')"
          :aria-label="
            t('agenda.item.openOf', {
              number: numberText,
              title: item.title,
            })
          "
          data-testid="agenda-merged-item-link"
        />

        <!-- As tall as the title's first line, so the read mark sits
             beside it (E-034); a click on a plain badge or a gap opens the
             document. -->
        <AgendaDocumentBadges
          v-if="merged"
          class="pointer-events-none relative z-[1] min-h-5 max-w-full sm:min-h-6 [&>:is(a,button,[title])]:pointer-events-auto"
          :document="merged"
          :edit-to="ctx.documentEditPath(merged)"
          :to="ctx.documentPath(merged)"
        />

        <UButton
          v-if="showMemberSubmit"
          size="sm"
          class="relative z-[1]"
          icon="i-lucide-file-up"
          :label="t('agenda.actions.submitDocument')"
          :aria-label="
            t('agenda.actions.submitDocumentIn', {
              number: numberText,
              title: item.title,
            })
          "
          @click="ctx.newDocument(node, 'member')"
        />
      </div>

      <p
        v-if="item.description"
        class="text-muted mt-1 max-w-prose text-sm whitespace-pre-line"
      >
        {{ item.description }}
      </p>

      <!-- Organize mode: editing controls -->
      <div
        v-if="showItemControls || showAddDocument"
        class="border-default mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-3"
      >
        <UDropdownMenu
          v-if="showItemControls"
          :items="moveMenuItems"
          :content="{ align: 'start' }"
        >
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            icon="i-lucide-move"
            trailing-icon="i-lucide-chevron-down"
            class="sm:hidden"
            :label="t('agenda.move.menu')"
            :aria-label="
              t('agenda.move.menuOf', {
                number: numberText,
                title: item.title,
              })
            "
            :data-agenda-move-menu="item.id"
          />
        </UDropdownMenu>
        <UFieldGroup
          v-if="showItemControls"
          size="xs"
          class="max-sm:hidden"
          :aria-label="t('agenda.move.group')"
          role="group"
        >
          <UTooltip
            v-for="entry in MOVES"
            :key="entry.move"
            :text="t(`agenda.move.${entry.move}Short`)"
          >
            <UButton
              color="neutral"
              variant="outline"
              :icon="entry.icon"
              :aria-label="moveLabel(entry.move)"
              :data-agenda-move="`${item.id}:${entry.move}`"
              :disabled="!ctx.canMove(item.id, entry.move)"
              @click="ctx.move(item.id, entry.move)"
            />
          </UTooltip>
        </UFieldGroup>
        <UButton
          v-if="showItemControls && ctx.moveTo"
          color="neutral"
          variant="outline"
          size="xs"
          class="max-sm:hidden"
          :icon="MOVE_TO_ICON"
          :label="t('agenda.move.to')"
          :aria-label="
            t('agenda.move.toOf', { number: numberText, title: item.title })
          "
          :disabled="!canMoveTo"
          :data-agenda-move-to="item.id"
          @click="ctx.moveTo?.(item.id)"
        />

        <p
          v-if="containerLabel"
          class="text-muted flex items-center gap-1.5 text-xs"
          data-testid="agenda-container-label"
        >
          <UIcon
            name="i-lucide-inbox"
            class="size-4 shrink-0"
            aria-hidden="true"
          />
          <span>{{ containerLabel }}</span>
        </p>

        <!-- Organize mode only: the item is voted by itself -->
        <p
          v-if="showItemControls && item.voted"
          class="text-muted flex items-center gap-1.5 text-xs"
          data-testid="agenda-voted-label"
        >
          <UIcon
            name="i-lucide-gavel"
            class="size-4 shrink-0"
            aria-hidden="true"
          />
          <span>{{ t("agenda.itemVote.label") }}</span>
        </p>

        <div class="ms-auto flex flex-wrap items-center justify-end gap-2">
          <UButton
            v-if="showAddDocument && !item.auto"
            color="neutral"
            variant="outline"
            size="sm"
            icon="i-lucide-file-plus"
            :label="t('agenda.actions.newDocument')"
            :aria-label="
              t('agenda.actions.newDocumentIn', {
                number: numberText,
                title: item.title,
              })
            "
            @click="ctx.newDocument(node, 'manager')"
          />
          <!-- «Editar» in view, the rest («Añadir subpunto», «Añadir varios
               documentos», «Eliminar» in a group of its own) in «Más» (M-029) -->
          <AgendaItemManageBar :item="node" menu />
        </div>
      </div>

      <!-- Documents -->
      <ul
        v-if="documents.length > 0 && !merged"
        class="mt-3 space-y-2"
        :aria-label="
          t('agenda.documentsOf', { number: numberText, title: item.title })
        "
      >
        <li v-for="document in documents" :key="document.id">
          <AgendaDocumentRow
            :document="document"
            :to="ctx.documentPath(document)"
            :edit-to="ctx.documentEditPath(document)"
            :compact="!organizing"
          >
            <!-- Organize mode: the record, without leaving the agenda. -->
            <template v-if="organizing && ctx.editRecord" #actions>
              <UTooltip :text="t('documents.editRecord')">
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  icon="i-lucide-file-cog"
                  class="max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center"
                  :aria-label="
                    t('documents.editRecordOf', { title: document.title })
                  "
                  @click="ctx.editRecord?.(document)"
                />
              </UTooltip>
            </template>
          </AgendaDocumentRow>
        </li>
      </ul>
    </div>

    <UButton
      v-if="foldable"
      color="neutral"
      variant="ghost"
      size="xs"
      class="ms-2 sm:ms-4"
      :icon="collapsed ? 'i-lucide-chevron-right' : 'i-lucide-chevron-down'"
      :label="foldLabel"
      :aria-label="
        t('agenda.fold.of', {
          action: foldLabel,
          number: numberText,
          title: item.title,
        })
      "
      :aria-expanded="!collapsed"
      :aria-controls="agendaChildrenId(item.id)"
      :data-agenda-fold="item.id"
      @click="ctx.toggleFold(item.id)"
    />

    <ol
      v-if="node.children.length > 0"
      v-show="!collapsed"
      :id="agendaChildrenId(item.id)"
      class="border-default ms-2 sm:ms-4"
      :class="
        childRows
          ? 'bg-default divide-default divide-y overflow-hidden rounded-lg border'
          : 'space-y-3 border-s ps-3 sm:ps-4'
      "
    >
      <AgendaItemNode
        v-for="child in node.children"
        :key="child.item.id"
        :node="child"
        :row="childRows"
      />
    </ol>
  </li>
</template>
