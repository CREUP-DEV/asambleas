import { nextTick } from "vue";
import { motionScrollBehavior } from "./motion";

/** The id of the first field in error that carries one, in the form's order. */
export function firstFormErrorId(
  errors: readonly { id?: string }[],
): string | null {
  return errors.find((error) => error.id)?.id ?? null;
}

/**
 * For a UForm's `@error` (ACC-8): brings the first field in error into view
 * and gives it the focus. UForm does neither, and its error message is no
 * live region, so a button at the foot of a long form seemed to do nothing,
 * on a phone and with a screen reader. Focusing the field reads it with its
 * error (UFormField ties them with aria-describedby).
 */
export async function focusFirstFormError(event: {
  errors: readonly { id?: string }[];
}): Promise<void> {
  await nextTick();
  const id = firstFormErrorId(event.errors);
  const field = id ? globalThis.document?.getElementById(id) : null;
  if (!field) return;
  field.scrollIntoView({ block: "center", behavior: motionScrollBehavior() });
  field.focus({ preventScroll: true });
}

/** What can take the focus inside a field that cannot (a radio group). */
const FOCUSABLE =
  '[role="radio"][tabindex="0"], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The same for a form without UForm whose fields say their error only once
 * it is sent (`attempted`, `tried`…; ACC-8): once the errors are drawn, the
 * first control inside `root` marked invalid (a UFormField's `error` puts
 * `aria-invalid="true"` on its control) comes into view and takes the
 * focus; a group that cannot (a radio group) gives it to its control.
 */
export async function focusFirstInvalidField(
  root: ParentNode | null | undefined,
): Promise<void> {
  await nextTick();
  const invalid = root?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!invalid) return;
  const field = invalid.matches(FOCUSABLE)
    ? invalid
    : (invalid.querySelector<HTMLElement>(FOCUSABLE) ?? invalid);
  field.scrollIntoView({ block: "center", behavior: motionScrollBehavior() });
  field.focus({ preventScroll: true });
}
