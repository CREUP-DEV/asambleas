import { isError } from "h3";
import type { Actor } from "../domain/actor";
import { logError } from "../core/logger";

/**
 * A live stream resolves its actor once, when it opens, and projects every
 * push with it (liveMessageReaches, the `amendments` channel's DTOs). So
 * that an account that loses its access, its role, a permission or its
 * member stops receiving them, the stream checks its actor again on the
 * heartbeat, every LIVE_ACTOR_CHECK_EVERY_PINGS pings (about 100 s), and
 * closes on a definite change; the client reconnects as whoever it is now,
 * or gets a 401 and says the session expired (useAssemblyLive).
 */

/** The stream checks its actor on one ping out of this many. */
export const LIVE_ACTOR_CHECK_EVERY_PINGS = 4;

/**
 * What a check found:
 * - `same`: the session is valid and the actor reads as when the stream
 *   opened;
 * - `changed`: definitely not the same reader any more (the session is gone
 *   or expired, the account lost access or no longer exists: a 401; or its
 *   fingerprint differs);
 * - `unknown`: the check failed for another reason (the database or the
 *   network), which says nothing about the reader.
 */
export type LiveActorCheck = "same" | "changed" | "unknown";

/**
 * What of an actor decides what a stream may carry to it: who it is, its
 * role, its effective permissions, the member it acts for and the
 * impersonation it runs under. Never its name, photo or last role sync,
 * which change without changing what it reads.
 */
export function liveActorFingerprint(
  actor: Pick<
    Actor,
    | "user"
    | "memberId"
    | "memberKind"
    | "isAdmin"
    | "permissions"
    | "impersonation"
  >,
): string {
  return JSON.stringify([
    actor.user.id,
    actor.user.roleId,
    actor.user.role?.name ?? null,
    actor.isAdmin,
    [...actor.permissions].sort(),
    actor.memberId,
    actor.memberKind,
    actor.impersonation?.id ?? null,
    actor.impersonation?.targetUserId ?? null,
  ]);
}

/** At most one unexpected check failure is logged in this window. */
export const LIVE_ACTOR_CHECK_LOG_INTERVAL_MS = 60_000;

let lastCheckLogAt = Number.NEGATIVE_INFINITY;
let skippedCheckLogs = 0;

/**
 * Logs a check that failed with something other than an HTTP error (a bug,
 * a broken import, the database): such a failure keeps every stream open
 * with the actor it opened with, so it must leave a trace. Once a minute at
 * most, for all streams together, so an outage that fails every room's
 * checks writes one line, not one per phone.
 */
export function logLiveActorCheckError(error: unknown): void {
  const now = Date.now();
  if (now - lastCheckLogAt < LIVE_ACTOR_CHECK_LOG_INTERVAL_MS) {
    skippedCheckLogs += 1;
    return;
  }
  lastCheckLogAt = now;
  const skipped = skippedCheckLogs;
  skippedCheckLogs = 0;
  logError("live.actor_check", error, { skipped });
}

/** Whether a failed resolution means the session no longer stands: a 401. */
export function isDefiniteAuthFailure(error: unknown): boolean {
  return isError(error) && error.statusCode === 401;
}

/**
 * Resolves the actor again (`resolve`, as a new request would) and compares
 * it with the fingerprint taken when the stream opened. Never throws; a
 * failure that is not an HTTP error is logged (logLiveActorCheckError).
 */
export async function checkLiveActor(
  fingerprint: string,
  resolve: () => Promise<Parameters<typeof liveActorFingerprint>[0]>,
): Promise<LiveActorCheck> {
  try {
    const actor = await resolve();
    return liveActorFingerprint(actor) === fingerprint ? "same" : "changed";
  } catch (error) {
    if (isDefiniteAuthFailure(error)) return "changed";
    if (!isError(error)) logLiveActorCheckError(error);
    return "unknown";
  }
}

/**
 * What a heartbeat does after its check. The ping itself never waits for
 * the check (it carries nothing, and a slow database must not silence the
 * stream past the client's watchdog), so this decides the rest:
 * - `ping`: keep the viewer online;
 * - `quiet`: leave the viewer as it is (the check could not tell who reads);
 * - `close`: close the stream; no markSeen.
 */
export type LiveHeartbeatAction = "ping" | "quiet" | "close";

/**
 * The heartbeat's schedule of checks for one stream. Each stream starts at
 * a random place in the cycle (`random`), so a room that reconnected in the
 * same second (after a restart) spreads its checks over the cycle instead
 * of hitting the database together. A check still running when the next
 * one is due is not doubled: that ping goes out without one. A failure that
 * says nothing (`unknown`) keeps the stream open, so a database hiccup
 * never makes a whole room reconnect at once.
 */
export function createLiveActorSchedule(options: {
  check: () => Promise<LiveActorCheck>;
  every?: number;
  random?: () => number;
}): { beat: () => Promise<LiveHeartbeatAction> } {
  const every = Math.max(
    1,
    Math.floor(options.every ?? LIVE_ACTOR_CHECK_EVERY_PINGS),
  );
  const random = options.random ?? Math.random;
  let count = Math.min(every - 1, Math.floor(random() * every));
  let checking = false;

  return {
    async beat() {
      count += 1;
      if (count % every !== 0 || checking) return "ping";
      checking = true;
      try {
        const result = await options.check();
        if (result === "changed") return "close";
        return result === "same" ? "ping" : "quiet";
      } catch (error) {
        logLiveActorCheckError(error);
        return "quiet";
      } finally {
        checking = false;
      }
    },
  };
}
