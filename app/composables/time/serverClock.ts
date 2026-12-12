import { readonly, ref, type Ref } from "vue";

/**
 * The server's clock as this device sees it (SAL-9): how far the device's
 * clock is from the server's, from the times the live stream carries (the
 * `ready` event's `serverNow` and every `ping`'s data, useAssemblyLive).
 * The turn timer (SessionSpeakerTimer) adds it to the device's time, so a
 * projection or a console whose clock is minutes off still counts a turn
 * from the server's `startedAt` as everyone else does.
 *
 * A sample is the server's time minus the device's when it arrives, that
 * is the offset minus the delay of the message; the delay is never
 * negative, so the highest of the last few samples is the closest. Under
 * a couple of seconds the device is taken as right: that much is the
 * network's delay, not the clock, and a well set clock must not move.
 */

/** Samples kept: the estimate is the highest of the last few (≈2.5 min). */
export const SERVER_CLOCK_SAMPLES = 6;
/** Below this the device's clock is taken as right. */
export const SERVER_CLOCK_DEAD_BAND_MS = 2_000;
/** A sample further off than this is malformed, not a clock. */
export const SERVER_CLOCK_MAX_OFFSET_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * One sample: the server's time (epoch ms, as a number or the ping's
 * string) minus the device's. Null for anything that is not a sensible
 * time.
 */
export function serverClockSample(
  serverNow: unknown,
  clientNow: number,
): number | null {
  const value =
    typeof serverNow === "string" && serverNow.trim() !== ""
      ? Number(serverNow)
      : serverNow;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  const sample = value - clientNow;
  return Math.abs(sample) > SERVER_CLOCK_MAX_OFFSET_MS ? null : sample;
}

/** The `serverNow` of a `ready` event's JSON data; null if there is none. */
export function readyServerNow(data: unknown): unknown {
  if (typeof data !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(data);
    return parsed && typeof parsed === "object" && "serverNow" in parsed
      ? parsed.serverNow
      : null;
  } catch {
    return null;
  }
}

/** The offset to add to the device's time: 0 within the dead band. */
export function serverClockOffset(samples: readonly number[]): number {
  if (samples.length === 0) return 0;
  const best = Math.max(...samples);
  return Math.abs(best) < SERVER_CLOCK_DEAD_BAND_MS ? 0 : Math.round(best);
}

// One per tab: every stream of the page feeds the same estimate.
const samples: number[] = [];
const offset = ref(0);

/** Takes in a time the server sent; a malformed one is ignored. */
export function recordServerTime(
  serverNow: unknown,
  clientNow: number = Date.now(),
): void {
  const sample = serverClockSample(serverNow, clientNow);
  if (sample === null) return;
  samples.push(sample);
  if (samples.length > SERVER_CLOCK_SAMPLES) samples.shift();
  offset.value = serverClockOffset(samples);
}

/** Milliseconds to add to the device's time to read the server's. */
export function useServerClockOffset(): Readonly<Ref<number>> {
  return readonly(offset);
}

/** For tests: forgets the samples. */
export function resetServerClock(): void {
  samples.length = 0;
  offset.value = 0;
}
