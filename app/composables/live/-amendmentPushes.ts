import type {
  AmendmentDto,
  LiveAmendmentsPushDto,
  LiveEventDto,
  PartialDocumentAmendmentsDto,
} from "~~/shared/types/api";

/**
 * The amendments the live stream pushed (`amendments` events,
 * server/utils/live/amendmentsPush.ts), for the room's copies of a
 * document's list: what partialAmendmentsRefetch would read with
 * GET .../amendments?ids= after a vote, an answer or an acceptance,
 * already answered as this page's reader reads them.
 *
 * A push answers an amendment only when it came after the last `change`
 * of that amendment on the stream: the server loads it after hearing the
 * events and sends it after their `change`, so a push that came before
 * one may predate it. A stream reopened forgets everything (`reset`):
 * the next `ready` reads everything again anyway.
 *
 * The leading dash keeps Nuxt from auto-importing this file
 * (`ignorePrefix`); import it explicitly.
 */

/** How many recent pushes are kept: a handful of batches is plenty. */
const KEPT_PUSHES = 64;

interface KeptPush {
  /** Its place among the stream's changes and pushes. */
  seq: number;
  push: LiveAmendmentsPushDto;
}

export interface AmendmentPushTracker {
  /** A `change` came on the stream (every one, in order). */
  change: (event: LiveEventDto) => void;
  /** An `amendments` push came (its raw data); malformed ones are dropped. */
  push: (data: unknown) => void;
  /** The stream was (re)opened: nothing from before counts. */
  reset: () => void;
  /**
   * The answer GET .../amendments?ids= would give for these ids of this
   * document, from the pushes that came after their last change, or null
   * when they do not cover every one (or disagree on the base text). Waits
   * up to `waitMs` for the pushes still missing, null at its end or on a
   * reset.
   */
  read: (
    documentId: string,
    ids: readonly string[],
    waitMs: number,
  ) => Promise<PartialDocumentAmendmentsDto | null>;
}

function parsePush(data: unknown): LiveAmendmentsPushDto | null {
  if (typeof data !== "string") return null;
  try {
    const value = JSON.parse(data) as Partial<LiveAmendmentsPushDto> | null;
    if (
      !value ||
      typeof value.documentId !== "string" ||
      !Array.isArray(value.ids) ||
      !Array.isArray(value.amendments) ||
      !Array.isArray(value.gone) ||
      !(typeof value.baseVersionId === "string" || value.baseVersionId === null)
    ) {
      return null;
    }
    return value as LiveAmendmentsPushDto;
  } catch {
    return null;
  }
}

export function amendmentPushTracker(): AmendmentPushTracker {
  let seq = 0;
  /** Bumped by every reset, which ends the reads waiting. */
  let epoch = 0;
  /** The seq of each amendment's last `change`. */
  const lastChange = new Map<string, number>();
  let pushes: KeptPush[] = [];
  const waiters = new Set<() => void>();

  /** The pushes answering `ids`, oldest first, or null when one is missing. */
  function covering(
    documentId: string,
    ids: readonly string[],
  ): KeptPush[] | null {
    const chosen = new Set<KeptPush>();
    for (const id of ids) {
      const changed = lastChange.get(id);
      // Never told of a change of it on this stream: nothing to match.
      if (changed === undefined) return null;
      let found: KeptPush | null = null;
      for (let index = pushes.length - 1; index >= 0; index -= 1) {
        const kept = pushes[index]!;
        if (kept.seq < changed) break;
        if (kept.push.documentId === documentId && kept.push.ids.includes(id)) {
          found = kept;
          break;
        }
      }
      if (!found) return null;
      chosen.add(found);
    }
    return [...chosen].sort((a, b) => a.seq - b.seq);
  }

  /** The pushes merged, the newer ones over the older; null if they differ. */
  function combine(
    chosen: readonly KeptPush[],
  ): PartialDocumentAmendmentsDto | null {
    const baseVersionId = chosen[0]!.push.baseVersionId;
    const amendments = new Map<string, AmendmentDto>();
    const gone = new Set<string>();
    for (const { push } of chosen) {
      if (push.baseVersionId !== baseVersionId) return null;
      for (const id of push.gone) {
        gone.add(id);
        amendments.delete(id);
      }
      for (const amendment of push.amendments) {
        amendments.set(amendment.id, amendment);
        gone.delete(amendment.id);
      }
    }
    return {
      amendments: [...amendments.values()],
      gone: [...gone],
      baseVersionId,
    };
  }

  function answer(
    documentId: string,
    ids: readonly string[],
  ): PartialDocumentAmendmentsDto | null {
    if (ids.length === 0) return null;
    const chosen = covering(documentId, ids);
    return chosen ? combine(chosen) : null;
  }

  function wake(): void {
    for (const waiter of [...waiters]) waiter();
  }

  return {
    change(event) {
      seq += 1;
      if (event.entityType === "amendment") lastChange.set(event.entityId, seq);
    },
    push(data) {
      const push = parsePush(data);
      if (!push) return;
      seq += 1;
      pushes.push({ seq, push });
      if (pushes.length > KEPT_PUSHES) pushes = pushes.slice(-KEPT_PUSHES);
      wake();
    },
    reset() {
      epoch += 1;
      lastChange.clear();
      pushes = [];
      wake();
    },
    read(documentId, ids, waitMs) {
      const now = answer(documentId, ids);
      if (now || waitMs <= 0) return Promise.resolve(now);
      return new Promise((resolve) => {
        const opened = epoch;
        const done = (value: PartialDocumentAmendmentsDto | null) => {
          clearTimeout(timer);
          waiters.delete(check);
          resolve(value);
        };
        // A newer change of one of the ids only asks for a newer push,
        // which answers this read too (what a GET would read now).
        const check = () => {
          if (epoch !== opened) {
            done(null);
            return;
          }
          const value = answer(documentId, ids);
          if (value) done(value);
        };
        const timer = setTimeout(() => done(null), waitMs);
        waiters.add(check);
      });
    },
  };
}
