/**
 * A row that scrolls sideways (tabs, the hub's sections) fades on each
 * side with more of it past the edge, as a hint that it scrolls (M-014,
 * M-040). Pure, so it is tested without a browser; useScrollFade reads the
 * edges. The classes are written out whole so Tailwind finds them.
 *
 * - `phone`: only below sm (where the row is short of room).
 * - `always`: at every width the row shows (the hub's sections show below
 *   lg only).
 */
export type ScrollFadeWhen = "phone" | "always";

const FADES: Record<
  ScrollFadeWhen,
  { both: string; start: string; end: string }
> = {
  phone: {
    both: "max-sm:mask-l-from-[calc(100%-1rem)] max-sm:mask-r-from-[calc(100%-1.5rem)]",
    start: "max-sm:mask-l-from-[calc(100%-1rem)]",
    end: "max-sm:mask-r-from-[calc(100%-1.5rem)]",
  },
  always: {
    both: "mask-l-from-[calc(100%-1rem)] mask-r-from-[calc(100%-1.5rem)]",
    start: "mask-l-from-[calc(100%-1rem)]",
    end: "mask-r-from-[calc(100%-1.5rem)]",
  },
};

/** `edges.left`/`right`: the row has reached that end (nothing past it). */
export function scrollFadeClass(
  edges: { left: boolean; right: boolean },
  when: ScrollFadeWhen = "phone",
): string {
  const fades = FADES[when];
  const start = !edges.left;
  const end = !edges.right;
  if (start && end) return fades.both;
  if (start) return fades.start;
  if (end) return fades.end;
  return "";
}

/**
 * The `scrollLeft` that puts a child in the middle of the row that scrolls
 * (M-014), kept within what the row can scroll. Boxes are the viewport's
 * (getBoundingClientRect), so the current `scrollLeft` is added back.
 */
export function centeredScrollLeft(input: {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
  row: { left: number; width: number };
  child: { left: number; width: number };
}): number {
  const { scrollLeft, scrollWidth, clientWidth, row, child } = input;
  const max = Math.max(0, scrollWidth - clientWidth);
  const target =
    scrollLeft + (child.left + child.width / 2) - (row.left + row.width / 2);
  return Math.min(max, Math.max(0, Math.round(target)));
}
