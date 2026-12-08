/**
 * Maps every item through `fn`, `size` at a time (each batch waits for the
 * one before it), and gives the results in the items' order: requests that
 * would take the sum of their latencies one after another, without sending
 * them all at once. The first failure rejects, as Promise.all does.
 */
export async function mapInBatches<T, R>(
  items: readonly T[],
  size: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const step = Math.max(1, Math.floor(size));
  const results: R[] = [];
  for (let start = 0; start < items.length; start += step) {
    const batch = items.slice(start, start + step);
    results.push(
      ...(await Promise.all(
        batch.map((item, offset) => fn(item, start + offset)),
      )),
    );
  }
  return results;
}
