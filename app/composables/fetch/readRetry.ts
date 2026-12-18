/**
 * The one retry of a read, the same for every read of the app (REC-15,
 * user's decision of 2026-12-09): `api.get`, the reads through
 * `useReadFetch` / `useLazyReadFetch` and the raw reads through `readFetch`
 * (./useReadFetch.ts) all wait READ_FETCH_OPTIONS' delay.
 *
 * Only the delay is shared, never `retry`: ofetch retries a GET or a HEAD
 * once and a POST, PUT, PATCH or DELETE never when `retry` is unset, so the
 * same options leave writes alone. It retries on a network failure and on
 * 408, 409, 425, 429, 500, 502, 503 and 504 (its default
 * `retryStatusCodes`, which no read changes).
 *
 * Pure: no Vue or Nuxt, so the tests and `useApi` import it in node.
 */

/** The least wait before a failed read's one retry. */
export const READ_RETRY_DELAY_MS = 300;
/** The random spread above READ_RETRY_DELAY_MS. */
export const READ_RETRY_SPREAD_MS = 500;

/**
 * How long a failed read waits before its one retry: 300 to 800 ms at
 * random, so a Wi-Fi blip in the room mends without every device asking
 * again at the same instant, and a restart's 503 is not asked twice back to
 * back. What the retry does not mend, the live stream's next event, a
 * poll, the console's and the projection's backoff (useRetryFailed) or a
 * «Reintentar» does.
 */
export function readRetryDelay(random: () => number = Math.random): number {
  return READ_RETRY_DELAY_MS + Math.floor(random() * READ_RETRY_SPREAD_MS);
}

/** The fetch options every read shares: the retry's delay, and only that. */
export const READ_FETCH_OPTIONS: Readonly<{ retryDelay: () => number }> = {
  retryDelay: () => readRetryDelay(),
};
