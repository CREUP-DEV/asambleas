/**
 * Keeps the last result of an expensive computation with the key it was
 * computed for: asked again with an equal key (every part the same by
 * `Object.is`), it returns that very result instead of computing it again.
 *
 * The validation inbox reloads its queue with every vote of the session, and
 * each reload brings every amendment as a new object (VAL-5): its operations
 * are a new array with the same content. AmendmentDiff keys its preview on
 * the base (the same reference while the document's text does not change)
 * and the operations as JSON, so a reload that changed nothing returns the
 * same preview, and the view drawn from it is not drawn again.
 */
export function createLastResultCache<R>(): (
  key: readonly unknown[],
  compute: () => R,
) => R {
  let lastKey: readonly unknown[] | null = null;
  let lastValue: R | undefined;
  return (key, compute) => {
    if (
      lastKey !== null &&
      lastKey.length === key.length &&
      lastKey.every((part, index) => Object.is(part, key[index]))
    ) {
      return lastValue as R;
    }
    const value = compute();
    lastKey = [...key];
    lastValue = value;
    return value;
  };
}
