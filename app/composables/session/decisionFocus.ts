/**
 * Where the focus goes after the Mesa decides an amendment in the console,
 * when the decision lost it (ACC-4): the next step of «Ahora en debate» or
 * the amendment's row. NowAmendment writes the attributes below literally.
 */

/** Where a decision was taken: «Ahora en debate» or the amendment's row. */
export type SessionDecisionPlace = "now" | "queue";

/** On NowAmendment's root, with the id of the amendment it shows. */
export const NOW_AMENDMENT_ATTR = "data-session-now-amendment";
/** On the one next step a decided amendment offers in «Ahora en debate». */
export const NOW_NEXT_STEP_ATTR = "data-session-next-step";
/** On the title of «Ahora en debate» (tabindex -1). */
export const NOW_TITLE_ATTR = "data-session-now-title";

type FocusDocument = Pick<Document, "querySelectorAll"> & {
  getElementById(id: string): Element | null;
};

/**
 * The focus is lost: nowhere, on the page's body, on an element no longer on
 * the page or on a control now disabled (as «Anterior»/«Siguiente» read it
 * in AmendmentDetail).
 */
export function focusLost(
  element: Element | null,
  body: Element | null,
): boolean {
  return (
    !element ||
    element === body ||
    !element.isConnected ||
    element.matches(":disabled")
  );
}

/**
 * Still inside a dialog that is closing: it gives the focus back as it goes,
 * so look again once it has.
 */
export function focusInClosingDialog(element: Element | null): boolean {
  return Boolean(element?.closest('[role="dialog"][data-state="closed"]'));
}

/**
 * In «Ahora en debate» on that amendment: its next step when it can take the
 * focus, else its title; null when it no longer shows that amendment.
 */
export function nowDecisionTarget(
  document: FocusDocument,
  id: string,
): HTMLElement | null {
  const root = [...document.querySelectorAll(`[${NOW_AMENDMENT_ATTR}]`)].find(
    (element) => element.getAttribute(NOW_AMENDMENT_ATTR) === id,
  );
  // It shows another amendment now.
  if (!root) return null;
  const next = root.querySelector<HTMLElement>(`[${NOW_NEXT_STEP_ATTR}]`);
  if (next && !next.matches(":disabled")) return next;
  return root.querySelector<HTMLElement>(`[${NOW_TITLE_ATTR}]`) ?? null;
}
