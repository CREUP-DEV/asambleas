import { READ_FETCH_OPTIONS } from "./readRetry";

/**
 * Every read of the app retries once, after the same random 300-800 ms
 * (REC-15, user's decision of 2026-12-09; ./readRetry.ts). Nuxt's own
 * `useFetch`, `useLazyFetch` and `$fetch` keep ofetch's immediate retry,
 * and neither `experimental.defaults.useFetch` (serialized to JSON, so no
 * function) nor a plugin (they bind `#build/fetch` when they load) can
 * change that, so the app reads through these instead:
 *
 * - `useReadFetch` and `useLazyReadFetch` in place of `useFetch` and
 *   `useLazyFetch` (Nuxt's `createUseFetch`: same signature, keys and
 *   dedupe);
 * - `readFetch` in place of a raw `$fetch` read;
 * - `useApi().get`, which reads with the same options.
 *
 * Writes go through `useApi().send`. `readRetry.test.ts` refuses a bare
 * `useFetch`, `useLazyFetch` or `$fetch` call anywhere else in the app.
 */

/** The app's `$fetch` for reads, with the shared retry delay. */
export const readFetch = $fetch.create({
  ...READ_FETCH_OPTIONS,
}) as typeof $fetch;

/** `useFetch` with the shared retry delay. */
export const useReadFetch = createUseFetch({ $fetch: readFetch });

/** `useLazyFetch` with the shared retry delay. */
export const useLazyReadFetch = createUseFetch({
  $fetch: readFetch,
  lazy: true,
});
