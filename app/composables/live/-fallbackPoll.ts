/**
 * How often useAssemblyLive polls while its stream stays down (after
 * FAILURES_BEFORE_POLLING failures in a row): 15 s, then 30 s, then every
 * 60 s, each drawn ±20 % at random so the devices of a room that lost the
 * server together do not refetch in step. The count starts again once the
 * stream is back (`ready`). A deploy or a restart answers 503 for some
 * tens of seconds: a fixed 15 s tick on every device of the room only
 * added waves of full refetches against a server that was coming up.
 *
 * The leading dash keeps Nuxt from auto-importing this file
 * (`ignorePrefix`); import it explicitly.
 */

/** The wait before each poll, by how many came before it; the last repeats. */
export const LIVE_FALLBACK_POLL_STEPS_MS = [15_000, 30_000, 60_000] as const;
/** How far a wait may move either way, as a share of it. */
export const LIVE_FALLBACK_POLL_JITTER = 0.2;

/**
 * The wait before the poll that follows `step` earlier ones (0 for the
 * first), with `random` in [0, 1) drawing its jitter.
 */
export function fallbackPollDelay(step: number, random: number): number {
  const steps = LIVE_FALLBACK_POLL_STEPS_MS;
  const index = Math.min(Math.max(0, Math.floor(step)), steps.length - 1);
  const base = steps[index]!;
  const share = Math.min(Math.max(random, 0), 1);
  const low = 1 - LIVE_FALLBACK_POLL_JITTER;
  return Math.round(base * (low + 2 * LIVE_FALLBACK_POLL_JITTER * share));
}
