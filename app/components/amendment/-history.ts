/**
 * Pure reads of an amendment's history (History.vue) for its votes, kept
 * apart so they can be tested without Nuxt (SEG-10): the counts a vote's
 * event carries, and the votes a later reopening annulled.
 */

type HistoryEvent = {
  type: string;
  payload?: Record<string, unknown> | null;
};

export type VoteCounts = {
  inFavor: number;
  against: number;
  /** Abstentions and blank votes together, as the bloc's detail counts them. */
  abstentions: number;
};

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * The counts of a vote recorded on an amendment_approved or
 * amendment_rejected event (`inFavor`, `against`, `abstentions`, `blank`);
 * null when it carries none (decided by assent, by its presenter, or an
 * event from before the counts were kept).
 */
export function voteCountsOf(
  payload: Record<string, unknown> | null | undefined,
): VoteCounts | null {
  const source = payload ?? {};
  const inFavor = count(source.inFavor);
  const against = count(source.against);
  if (inFavor === null || against === null) return null;
  return {
    inFavor,
    against,
    abstentions: (count(source.abstentions) ?? 0) + (count(source.blank) ?? 0),
  };
}

/**
 * The votes a reopening annulled: the `voidedVoteId` of every
 * amendment_reopened event (the outcome vote the amendment had then).
 */
export function annulledVoteIds(events: readonly HistoryEvent[]): Set<string> {
  const ids = new Set<string>();
  for (const event of events) {
    if (event.type !== "amendment_reopened") continue;
    const id = event.payload?.voidedVoteId;
    if (typeof id === "string" && id) ids.add(id);
  }
  return ids;
}

/** The vote counts recorded by each vote id on the decision events. */
export function voteCountsById(
  events: readonly HistoryEvent[],
): Map<string, VoteCounts> {
  const byId = new Map<string, VoteCounts>();
  for (const event of events) {
    if (
      event.type !== "amendment_approved" &&
      event.type !== "amendment_rejected"
    ) {
      continue;
    }
    const id = event.payload?.voteId;
    const counts = voteCountsOf(event.payload);
    if (typeof id === "string" && id && counts) byId.set(id, counts);
  }
  return byId;
}
