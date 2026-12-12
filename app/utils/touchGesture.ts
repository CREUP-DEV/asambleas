/**
 * Whether a context menu gesture over the editor (BlockEditor) came from a
 * finger or a pen: a long press there is the system's own selection and
 * «Pegar», which the editor's right-click menu must leave alone. Pure, so
 * it is tested without a browser.
 */

/** The last `pointerdown` seen on the editor and when (ms). */
export interface PointerRecord {
  type: string;
  at: number;
}

/**
 * How long a `pointerdown` still tells the gesture: a long press fires its
 * `contextmenu` some 500 ms to 1 s after it, and Reka's own long press
 * opens after 700 ms.
 */
export const GESTURE_WINDOW_MS = 2_000;

/**
 * True for a touch or a pen. Read in order: the last `pointerdown` on the
 * editor, when recent (the `contextmenu` event's own `pointerType` says
 * "mouse" for a long press on some mobile browsers, and Safari's is a plain
 * MouseEvent without one); else the event's own `pointerType`, when it has
 * one; else whether the device has only a coarse pointer (`coarseOnly`,
 * asked only then).
 */
export function isTouchGesture(input: {
  recorded: PointerRecord | null;
  now: number;
  eventPointerType?: string | null;
  coarseOnly: () => boolean;
}): boolean {
  const { recorded, now } = input;
  if (recorded && recorded.type && now - recorded.at <= GESTURE_WINDOW_MS) {
    return recorded.type !== "mouse";
  }
  const own = input.eventPointerType;
  if (own === "touch" || own === "pen") return true;
  if (own === "mouse") return false;
  return input.coarseOnly();
}

/**
 * A device whose pointers are all coarse: a phone or a tablet without a
 * mouse or a trackpad. A laptop with a touch screen has a fine one too.
 */
export function coarsePointerOnly(
  matchMedia: ((query: string) => { matches: boolean }) | undefined,
): boolean {
  if (!matchMedia) return false;
  return (
    matchMedia("(pointer: coarse)").matches &&
    !matchMedia("(any-pointer: fine)").matches
  );
}
