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
