/**
 * The gutter's markers in the order of the text (ACC-ENM-14): the markers
 * come per amendment, so an amendment over articles 3 and 20 would put the
 * 20 before another one's 10. Only the ones placed (measured) are kept, top
 * to bottom; equal tops keep their order.
 */
export function markersInTextOrder<T>(
  entries: readonly (readonly [string, T])[],
  positions: Readonly<Record<string, { top: number }>>,
): [string, T][] {
  return entries
    .filter(([id]) => positions[id] !== undefined)
    .map((entry, index) => ({ entry, index }))
    .sort(
      (a, b) =>
        positions[a.entry[0]]!.top - positions[b.entry[0]]!.top ||
        a.index - b.index,
    )
    .map(({ entry }) => [entry[0], entry[1]]);
}

/**
 * The marker a key moves to in the gutter's toolbar (E-050): arrows step,
 * Home and End jump; null for any other key or an empty gutter.
 */
export function markerStep(
  ids: readonly string[],
  current: string | null,
  key: string,
): string | null {
  if (ids.length === 0) return null;
  const at = current ? ids.indexOf(current) : -1;
  switch (key) {
    case "ArrowDown":
    case "ArrowRight":
      return ids[Math.min(ids.length - 1, at + 1)] ?? null;
    case "ArrowUp":
    case "ArrowLeft":
      return ids[Math.max(0, at - 1)] ?? null;
    case "Home":
      return ids[0] ?? null;
    case "End":
      return ids.at(-1) ?? null;
    default:
      return null;
  }
}
