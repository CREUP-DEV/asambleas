import {
  isSessionAwaitingValidation,
  sessionQueueOrder,
  sessionRowAfterDecision,
} from "./sessionModel";
import { nowDecisionTarget, type SessionDecisionPlace } from "./decisionFocus";
import type { ConsoleData } from "./useConsoleData";
import type { ConsoleQueue } from "./useConsoleQueue";

/**
 * The amendment the Mesa console's shortcuts act on and where the page
 * focus goes after a decision (part of useSessionConsole, ARQ-13). The
 * focus given back once a decision is taken (focusAfterDecision) waits for
 * the dialogs, and stays with them in useSessionConsole.ts.
 */
export function useConsoleFocus(data: ConsoleData, queueState: ConsoleQueue) {
  const { debate, documentId, byId } = data;
  const { queue, queueOrder } = queueState;

  /**
   * The amendment the keyboard shortcuts act on. One the Secretaría has not
   * validated yet is never a target: the Mesa cannot decide it.
   */
  const focusedId = ref<string | null>(null);
  const focused = computed(() => {
    const amendment = focusedId.value
      ? (byId.value.get(focusedId.value) ?? null)
      : null;
    return amendment && !isSessionAwaitingValidation(amendment)
      ? amendment
      : null;
  });

  /** Moves the page focus to an amendment's card, wherever it now sits. */
  function focusCard(id: string): void {
    if (!import.meta.client) return;
    void nextTick(() => {
      window.document.getElementById(`session-amendment-${id}`)?.focus();
    });
  }

  /**
   * Where a decision on an amendment is taken when the caller does not say
   * (a key, the composer's vote): «Ahora en debate» for the amendment in
   * debate, else its row.
   */
  function decisionPlaceOf(id: string): SessionDecisionPlace {
    return debate.value?.amendmentId === id ? "now" : "queue";
  }

  /**
   * Where the focus goes after a decision on an amendment taken at `place`:
   * the next step of «Ahora en debate» or its title, or the amendment's row
   * (the next one shown when «Ocultar decididas» hid it).
   */
  function decisionFocusTarget(
    place: SessionDecisionPlace,
    id: string,
  ): HTMLElement | null {
    const doc = window.document;
    if (place === "now") return nowDecisionTarget(doc, id);
    const row = sessionRowAfterDecision(
      sessionQueueOrder(queue.value),
      queueOrder.value,
      id,
    );
    return row
      ? (doc.getElementById(`session-amendment-${row}`) as HTMLElement | null)
      : null;
  }

  // Another document clears the target, except the one in debate, whose
  // debated amendment stays the target (the watcher below may run first
  // when the debate jumps to another document).
  watch(documentId, (id) => {
    const live = debate.value;
    focusedId.value =
      id && live?.documentId === id ? (live.amendmentId ?? null) : null;
  });

  /**
   * The shortcuts follow the debate: when it moves on (from this device or
   * another), the amendment now debated becomes their target, or none when
   * the debate is cleared, whatever row had been selected or has the DOM
   * focus. `focused` resolves the id once its document's amendments arrive.
   */
  watch(
    () => debate.value?.amendmentId ?? null,
    (id) => {
      focusedId.value = id;
    },
  );

  /** Moves the keyboard focus through the queue (j/k). */
  function moveFocus(step: 1 | -1): string | null {
    const order = queueOrder.value;
    if (order.length === 0) return null;
    const index = focusedId.value ? order.indexOf(focusedId.value) : -1;
    const next =
      index === -1
        ? step > 0
          ? 0
          : order.length - 1
        : Math.min(order.length - 1, Math.max(0, index + step));
    focusedId.value = order[next] ?? null;
    return focusedId.value;
  }

  return {
    focusedId,
    focused,
    focusCard,
    decisionPlaceOf,
    decisionFocusTarget,
    moveFocus,
  };
}

export type ConsoleFocus = ReturnType<typeof useConsoleFocus>;
