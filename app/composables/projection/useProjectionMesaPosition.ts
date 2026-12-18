import type { Ref } from "vue";
import type { LivePointerDto, LiveScrollDto } from "~~/shared/types/api";
import { isNewerScroll } from "~/components/live-view/-model";
import {
  EMPTY_POINTER_STATE,
  applyPointerEvents,
  type PointerState,
} from "~/composables/session/pointerState";
import { usePointerFade } from "~/composables/session/usePointerFade";
import { applyScrollAnchor } from "~/utils/scrollAnchor";
import { loadFormulaEngine } from "~~/shared/utils/content/formula";
import type { ProjectionRead } from "./useProjectionTally";

/**
 * Where the Mesa has the document in debate scrolled, on the projection.
 *
 * The projection shows the part of the document the Mesa has in view in
 * its console (user's decision of 2026-11-18): the block or page at the
 * top of the Mesa's box and how far into it, applied to this box whatever
 * its size. Each position arrives on the stream (`scroll`, through
 * `onMesaScroll`); a projection that opens, or moves to another document,
 * reads the last one.
 *
 * The Mesa's pointer on the document too: the dot, the ripples of a click
 * and the strokes it draws, placed on the same block or page (SessionPointer-
 * Layer), fading as they do on the Mesa's screen (`onMesaPointer`). A new
 * document starts clean.
 */
export function useProjectionMesaPosition(options: {
  read: ProjectionRead;
  assemblyUrl: Readonly<Ref<string>>;
  documentId: Readonly<Ref<string | null>>;
}) {
  const { read, assemblyUrl, documentId } = options;

  /** The document's scrolling box (template ref). */
  const documentBox = ref<HTMLElement | null>(null);
  /** The document's content inside it (template ref). */
  const documentContent = ref<HTMLElement | null>(null);
  const mesaScroll = ref<LiveScrollDto | null>(null);
  // Temml loads on demand (formula.ts), and a formula drawn once it arrives
  // changes the text's height under a position already applied: the room's
  // screen asks for it at once, while the document loads, and applies the
  // Mesa's position again if the text was drawn before it arrived
  // (ContentView's `redrawn`).
  if (import.meta.client) loadFormulaEngine().catch(() => {});

  const mesaPointer = shallowRef<PointerState>(EMPTY_POINTER_STATE);
  usePointerFade(mesaPointer);
  function onMesaPointer(pointer: LivePointerDto): void {
    if (pointer.documentId !== documentId.value) return;
    mesaPointer.value = applyPointerEvents(
      mesaPointer.value,
      pointer.events,
      Date.now(),
    );
  }
  watch(documentId, () => {
    mesaPointer.value = EMPTY_POINTER_STATE;
  });

  function followMesaScroll(): void {
    const scroll = mesaScroll.value;
    const box = documentBox.value;
    if (!scroll || !box || scroll.documentId !== documentId.value) return;
    applyScrollAnchor(box, scroll.anchor);
  }

  function onMesaScroll(scroll: LiveScrollDto): void {
    mesaScroll.value = scroll;
    followMesaScroll();
  }

  async function readMesaScroll(): Promise<void> {
    if (!documentId.value) return;
    try {
      const scroll = await read<LiveScrollDto | null>(
        `${assemblyUrl.value}/live-scroll`,
      );
      // A position that came on the stream meanwhile is newer: keep it.
      if (scroll && isNewerScroll(mesaScroll.value, scroll)) {
        onMesaScroll(scroll);
      }
    } catch {
      // The next position the Mesa sends puts it right.
    }
  }
  watch(documentId, () => void readMesaScroll(), { immediate: true });
  watch(documentBox, () => followMesaScroll(), { flush: "post" });

  return {
    documentBox,
    documentContent,
    mesaPointer,
    followMesaScroll,
    onMesaScroll,
    onMesaPointer,
  };
}
