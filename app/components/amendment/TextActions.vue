<script setup lang="ts">
import type { ContextMenuItem } from "@nuxt/ui";
import type { TextSpan } from "~/composables/document/documentLinks";
import {
  keyMayShowSelectionBar,
  selectionBarPlacement,
  type BarPlacement,
} from "./-selectionBar";
import { nextTouchSelection } from "./-touchSelection";
import {
  coarsePointerOnly,
  isTouchGesture,
  type PointerRecord,
} from "~/utils/touchGesture";

/**
 * Acting from the text itself: a right click on the
 * published text it wraps opens a menu, like the editor's; selecting some
 * of it with a mouse or the keyboard shows a small bar over the selection
 * with the same two actions, so nobody has to know about the right click.
 *
 * - "Hacer enmienda aquí" (`amend`, for whoever may amend): the editor
 *   opens at that paragraph and, when the reader had some text selected,
 *   with that text selected, ready to be written over. A shortcut of
 *   "Presentar enmienda": it creates nothing, it only says where the
 *   editor opens.
 * - "Añadir nota aquí" (`note`, where the account keeps private notes):
 *   a note on the selected text, or on the whole paragraph without one.
 * - "Copiar" stays, since the menu takes the place of the browser's own;
 *   Shift with the right click still opens that one.
 *
 * The bar carries only the two actions (copying a selection needs no
 * button). It shows once the selection is made, never while dragging; it
 * never takes the focus, and Escape, a press elsewhere or losing the
 * selection hide it. Not on a touch screen: the system's own selection
 * menu sits there.
 *
 * On a touch screen (M-051) a long press is the system's own: it selects
 * text and shows the system's menu, never this one (as in the editor,
 * UXM-2; `isTouchGesture`). The text selected with a finger is kept
 * (`touchSelection`, `-touchSelection.ts`) for the page to offer «Hacer
 * enmienda sobre la selección» in «Más» and «Añadir nota sobre la
 * selección» in the notes' panel (`amendSelection`, `noteSelection`).
 *
 * With neither action it is just its content.
 */
const props = withDefaults(
  defineProps<{
    /** The viewer may amend this text now. */
    amend?: boolean;
    /** The account keeps private notes on this text. */
    note?: boolean;
    /** Blocks that can be amended (the base's); every block by default. */
    accept?: (blockId: string) => boolean;
  }>(),
  { amend: false, note: false, accept: undefined },
);

const emit = defineEmits<{
  /** Open the editor at this block, with this text selected if any. */
  amend: [blockId: string, span: TextSpan | null];
  /** Write a private note on this block, on this text if any. */
  note: [blockId: string, span: TextSpan | null];
}>();

const { t } = useI18n();

const box = useTemplateRef<HTMLElement>("box");

/** Where the menu was opened: the paragraph, and the selection if any. */
const target = ref<{
  blockId: string;
  span: TextSpan | null;
  text: string;
} | null>(null);

function blockOf(node: Node | null): HTMLElement | null {
  const root = box.value;
  const element =
    node instanceof Element ? node : (node?.parentElement ?? null);
  const block = element?.closest<HTMLElement>("[data-block-id]") ?? null;
  const id = block?.dataset.blockId;
  if (!root || !block || !id || !root.contains(block)) return null;
  return props.accept && !props.accept(id) ? null : block;
}

/** Characters of the block's text before a point of the selection. */
function offsetIn(block: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(block);
  range.setEnd(node, offset);
  return range.toString().length;
}

/** The text selected inside this view, as a span of its blocks. */
function selectedSpan(): { span: TextSpan; text: string } | null {
  const root = box.value;
  const current = window.getSelection();
  if (!root || !current || current.isCollapsed || current.rangeCount === 0) {
    return null;
  }
  const range = current.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const text = range.toString();
  if (!text.trim()) return null;
  const startBlock = blockOf(range.startContainer);
  if (!startBlock) return null;
  const endBlock = blockOf(range.endContainer);
  const start = {
    blockId: startBlock.dataset.blockId!,
    offset: offsetIn(startBlock, range.startContainer, range.startOffset),
  };
  // A selection that ends outside the text stops at the end of its block.
  const end = endBlock
    ? {
        blockId: endBlock.dataset.blockId!,
        offset: offsetIn(endBlock, range.endContainer, range.endOffset),
      }
    : {
        blockId: start.blockId,
        offset: (startBlock.textContent ?? "").length,
      };
  return { span: { start, end }, text };
}

/**
 * Before the menu opens: where the click fell. Off a paragraph, or with
 * Shift, the browser's own menu opens instead.
 */
function onContextMenu(event: MouseEvent): void {
  hideBar();
  // A finger's or a pen's long press: the system's selection and menu,
  // which the menu's trigger would cancel to open its own. Never
  // `preventDefault`.
  if (touchGesture(event)) {
    target.value = null;
    event.stopPropagation();
    return;
  }
  const selected = selectedSpan();
  const block = blockOf(event.target as Node | null);
  if (event.shiftKey || (!block && !selected)) {
    target.value = null;
    event.stopPropagation();
    return;
  }
  target.value = {
    blockId: selected?.span.start.blockId ?? block!.dataset.blockId!,
    span: selected?.span ?? null,
    text: selected?.text ?? "",
  };
}

/* A finger or a mouse */

/**
 * The last `pointerdown` anywhere, which comes before a long press's
 * `contextmenu`, Reka's own long press (700 ms) and the selection it makes;
 * a key forgets it, so the keyboard's menu key still opens the menu.
 */
let lastPointer: PointerRecord | null = null;

function touchGesture(event?: MouseEvent): boolean {
  return isTouchGesture({
    recorded: lastPointer,
    now: Date.now(),
    eventPointerType: (event as PointerEvent | undefined)?.pointerType,
    coarseOnly: () =>
      coarsePointerOnly(
        typeof window.matchMedia === "function"
          ? (query) => window.matchMedia(query)
          : undefined,
      ),
  });
}

/** The menu opens for a mouse or the keyboard, never from a long press. */
const menuOpen = ref(false);
function onMenuOpenChange(open: boolean): void {
  if (open && touchGesture()) return;
  menuOpen.value = open;
}

/* The text selected with a finger (M-051) */

interface KeptSelection {
  blockId: string;
  span: TextSpan;
  text: string;
}
const kept = shallowRef<KeptSelection | null>(null);

/** Whether its paragraph is still in this text (another document drops it). */
function keptStillShown(at: KeptSelection): boolean {
  return Boolean(
    box.value?.querySelector(`[data-block-id="${CSS.escape(at.blockId)}"]`),
  );
}

function takeKept(): KeptSelection | null {
  const at = kept.value;
  kept.value = nextTouchSelection(at, { kind: "forget" });
  return at && keptStillShown(at) ? at : null;
}

/** The kept selection's text, for the page's entries; null without one. */
const touchSelection = computed(() =>
  kept.value ? { text: kept.value.text } : null,
);

/** The editor at the kept selection, as «Hacer enmienda aquí» does. */
function amendSelection(): void {
  const at = takeKept();
  if (!at || !props.amend) return;
  window.getSelection()?.removeAllRanges();
  emit("amend", at.blockId, at.span);
}

/** A note on the kept selection, as «Añadir nota aquí» does. */
function noteSelection(): void {
  const at = takeKept();
  if (!at || !props.note) return;
  emit("note", at.blockId, at.span);
}

function forgetSelection(): void {
  kept.value = nextTouchSelection(kept.value, { kind: "forget" });
}

/* The bar over the selection */

const bar = useTemplateRef<HTMLElement>("bar");
const barSize = useElementSize(bar, undefined, { box: "border-box" });

/** The selection the bar acts on, while it shows. */
const barTarget = ref<{
  blockId: string;
  span: TextSpan;
  range: Range;
} | null>(null);
const barAt = ref<BarPlacement | null>(null);
/** The selection Escape hid the bar for: it stays hidden until that changes. */
let dismissed: string | null = null;

function spanKey(span: TextSpan): string {
  return JSON.stringify([span.start, span.end]);
}

function hideBar(): void {
  barTarget.value = null;
  barAt.value = null;
}

function placeBar(): void {
  const at = barTarget.value;
  if (!at) return;
  const lines = at.range.getClientRects();
  const first = lines[0];
  const last = lines[lines.length - 1];
  // The text it covered was redrawn (a live update): nothing to point at.
  if (!first || !last) {
    hideBar();
    return;
  }
  barAt.value = selectionBarPlacement(
    first,
    last,
    { width: barSize.width.value, height: barSize.height.value },
    { width: window.innerWidth, height: window.innerHeight },
  );
}

/** Shows the bar over the current selection, if it lies in this text. */
function showBar(): void {
  const selected = selectedSpan();
  const current = window.getSelection();
  if (!selected || !current || current.rangeCount === 0) {
    hideBar();
    return;
  }
  if (dismissed === spanKey(selected.span)) return;
  dismissed = null;
  barTarget.value = {
    blockId: selected.span.start.blockId,
    span: selected.span,
    range: current.getRangeAt(0).cloneRange(),
  };
  placeBar();
}

function inBar(target: EventTarget | null): boolean {
  return target instanceof Node && Boolean(bar.value?.contains(target));
}

const doc = document;
const win = window;

// Pressing anywhere but on the bar starts over: no bar while dragging.
useEventListener(
  doc,
  "pointerdown",
  (event: PointerEvent) => {
    lastPointer = { type: event.pointerType, at: Date.now() };
    if (!inBar(event.target)) hideBar();
  },
  { capture: true, passive: true },
);
// A tap on the text drops the kept selection; a scroll fires no click.
useEventListener(box, "click", () => {
  kept.value = nextTouchSelection(kept.value, { kind: "tap-inside" });
});
useEventListener(doc, "pointerup", (event: PointerEvent) => {
  if (inBar(event.target)) return;
  if (event.pointerType !== "mouse") {
    hideBar();
    return;
  }
  // The browser settles a double or triple click's selection after this.
  setTimeout(showBar, 0);
});
useEventListener(doc, "keyup", (event: KeyboardEvent) => {
  if (keyMayShowSelectionBar(event.key)) showBar();
});
useEventListener(doc, "keydown", (event: KeyboardEvent) => {
  lastPointer = null;
  if (event.key !== "Escape") return;
  // Also before the bar shows: a quick Escape after selecting keeps it away.
  const span = barTarget.value?.span ?? selectedSpan()?.span;
  if (!span) return;
  dismissed = spanKey(span);
  hideBar();
});
useEventListener(doc, "selectionchange", () => {
  const selected = selectedSpan();
  if (selected) {
    kept.value = nextTouchSelection(kept.value, {
      kind: "selection",
      selected: {
        blockId: selected.span.start.blockId,
        span: selected.span,
        text: selected.text,
      },
      touch: touchGesture(),
    });
    return;
  }
  // Collapsed: the kept selection stays (tapping «Más» collapses it on iOS).
  // A selection made again from nothing is a new one, even of the same text.
  dismissed = null;
  hideBar();
});
useEventListener(win, "scroll", placeBar, { capture: true, passive: true });
useEventListener(win, "resize", placeBar, { passive: true });
// Its size is known once it renders: place it again then.
watch([barSize.width, barSize.height], placeBar);

function barAmend(): void {
  const at = barTarget.value;
  if (!at) return;
  hideBar();
  window.getSelection()?.removeAllRanges();
  emit("amend", at.blockId, at.span);
}

function barNote(): void {
  const at = barTarget.value;
  if (!at) return;
  hideBar();
  emit("note", at.blockId, at.span);
}

const items = computed<ContextMenuItem[][]>(() => [
  [
    ...(props.amend
      ? [
          {
            label: t("workspace.amendHere"),
            icon: "i-lucide-pencil-line",
            onSelect: () => {
              const at = target.value;
              if (!at) return;
              window.getSelection()?.removeAllRanges();
              emit("amend", at.blockId, at.span);
            },
          },
        ]
      : []),
    ...(props.note
      ? [
          {
            label: t("notes.addHere"),
            icon: "i-lucide-sticky-note",
            onSelect: () => {
              const at = target.value;
              if (at) emit("note", at.blockId, at.span);
            },
          },
        ]
      : []),
  ],
  [
    {
      label: t("common.editor.contextMenu.copy"),
      icon: "i-lucide-copy",
      kbds: ["meta", "c"],
      disabled: !target.value?.text,
      onSelect: () => {
        const text = target.value?.text;
        if (text) void navigator.clipboard?.writeText(text);
      },
    },
  ],
]);

defineExpose({
  touchSelection,
  amendSelection,
  noteSelection,
  forgetSelection,
});
</script>

<template>
  <div
    v-if="amend || note"
    ref="box"
    data-testid="amend-from-text"
    @contextmenu.capture="onContextMenu"
  >
    <UContextMenu
      :items="items"
      :modal="false"
      :open="menuOpen"
      @update:open="onMenuOpenChange"
    >
      <!-- The menu's trigger -->
      <div class="cx-text-actions-trigger">
        <slot />
      </div>
    </UContextMenu>

    <!-- Pressing it keeps the selection; it never takes the focus away -->
    <div
      v-if="barTarget"
      ref="bar"
      role="toolbar"
      :aria-label="t('workspace.selectionBar.label')"
      data-testid="selection-bar"
      class="border-default bg-default fixed z-40 flex gap-1 rounded-lg border p-1 shadow-lg"
      :class="{ invisible: !barAt || !barSize.width.value }"
      :style="barAt ? { top: `${barAt.top}px`, left: `${barAt.left}px` } : {}"
      @mousedown.prevent
      @contextmenu.prevent.stop
    >
      <UButton
        v-if="amend"
        color="neutral"
        variant="ghost"
        size="sm"
        icon="i-lucide-pencil-line"
        :label="t('workspace.selectionBar.amend')"
        @click="barAmend"
      />
      <UButton
        v-if="note"
        color="neutral"
        variant="ghost"
        size="sm"
        icon="i-lucide-sticky-note"
        :label="t('workspace.selectionBar.note')"
        @click="barNote"
      />
    </div>
  </div>
  <slot v-else />
</template>

<style>
/* The context menu's trigger sets `-webkit-touch-callout: none` on itself
   (Reka), which the text inherits: on iOS a long press over the text then
   loses the system's callout (select, copy). The text takes it back
   (M-051, as the editor does); on a desktop the property does nothing. */
.cx-text-actions-trigger > * {
  -webkit-touch-callout: default;
}
</style>
