import type {
  LiveTally,
  LiveTallyGroup,
  LiveTallyReveal,
  VoteDto,
  VoteInput,
} from "~~/shared/types/api";
import { VOTE_QUESTION_MAX_LENGTH } from "~~/shared/utils/schemas/vote";
import type { ElectionInput } from "~~/shared/utils/election";
import { SECRET_BALLOT_KEYS } from "~~/shared/utils/votes";

/**
 * What a vote form of the session console announces on the projection
 * while a secret vote is counted (POST .../live-tally). Pure, so it is
 * unit-tested on its own (liveTally.test.ts).
 */

/** What is voted, as the dialog that holds the form knows it. */
export interface LiveTallyAnnounce {
  subject: LiveTally["subject"];
  /** What the Mesa wrote is voted (an agenda item's vote), if anything. */
  question?: string | null;
  /**
   * The amendments a bloc or alternatives vote puts to the room, by id:
   * the projection words them in its own language, so the console never
   * sends a sentence written in the Mesa's.
   */
  group?: LiveTallyGroup | null;
}

/**
 * A count's amendments (LiveTally.group) as a recorded vote carries them,
 * for the projection to read their codes as it does a result's
 * (liveVoteAmendments, liveVoteGroupSubject). An option's `count` is
 * unused there: the running count goes in `options`.
 */
export function liveTallyGroupVote(
  group: LiveTallyGroup | null | undefined,
): Pick<VoteDto, "blocAmendmentIds" | "options"> {
  return {
    blocAmendmentIds: group?.kind === "bloc" ? [...group.amendmentIds] : null,
    options:
      group?.kind === "alternatives"
        ? group.options.map((ids) => ({ amendmentIds: [...ids], count: 0 }))
        : null,
  };
}

/**
 * The announcement for a vote form (user's decision of 2026-11-19): only a
 * secret vote counted in the console while the session is open, and only
 * once the Mesa has picked how the room follows the count, so nothing goes
 * on screen before («Al final, con el resultado» or «En directo, papeleta a
 * papeleta»). It names what is voted and its question; the running count
 * goes only when it is shown ballot by ballot (`counts` null otherwise).
 * Null means nothing on screen.
 */
export function sessionLiveTally(
  vote: Pick<
    VoteInput,
    "method" | "inFavor" | "against" | "blank" | "invalid" | "majority"
  >,
  options: {
    /** The console's session is open (its form counts for the room). */
    counting: boolean;
    reveal: LiveTallyReveal | null;
    announce?: LiveTallyAnnounce | null;
    /** The base the Mesa counts on (the latest headcount), if known. */
    present: number | null;
  },
): LiveTally | null {
  if (!options.counting || vote.method !== "secret" || !options.reveal) {
    return null;
  }
  const question =
    options.announce?.question?.trim().slice(0, VOTE_QUESTION_MAX_LENGTH) ||
    null;
  const group = options.announce?.group ?? null;
  return {
    subject: options.announce?.subject ?? null,
    question,
    ...(group ? { group } : {}),
    method: vote.method,
    reveal: options.reveal,
    counts:
      options.reveal === "live"
        ? {
            inFavor: vote.inFavor ?? 0,
            against: vote.against ?? 0,
            blank: vote.blank ?? 0,
            invalid: vote.invalid ?? 0,
          }
        : null,
    present: options.present,
    majority: vote.majority ?? "simple",
  };
}

/**
 * The count of an election on screen (user's decision of 2026-11-21): only
 * from the console of an open session and while the Mesa has «Mostrar el
 * recuento en la proyección» on, whatever the method. It names the
 * candidates, the posts and the rule, and carries each candidate's votes,
 * the blank and invalid ballots and, when a ballot may mark several, the
 * ballots that marked someone, as they are entered. Null means nothing on
 * screen.
 */
export function sessionElectionTally(
  election: Pick<
    ElectionInput,
    "candidates" | "counts" | "ballots" | "posts" | "maxChoices" | "rule"
  >,
  vote: Pick<VoteInput, "method" | "blank" | "invalid">,
  options: {
    counting: boolean;
    projected: boolean;
    announce?: LiveTallyAnnounce | null;
    present: number | null;
  },
): LiveTally | null {
  if (!options.counting || !options.projected) return null;
  // A name still empty goes empty: the projection says «Candidatura N».
  const candidates = election.candidates.map((name) => name.trim());
  return {
    subject: options.announce?.subject ?? null,
    question:
      options.announce?.question?.trim().slice(0, VOTE_QUESTION_MAX_LENGTH) ||
      null,
    method: vote.method,
    reveal: "live",
    counts: {
      inFavor: 0,
      against: 0,
      blank: vote.blank ?? 0,
      invalid: vote.invalid ?? 0,
    },
    election: {
      candidates,
      counts: candidates.map((_, index) => election.counts[index] ?? 0),
      ballots: election.maxChoices > 1 ? election.ballots : null,
      posts: election.posts,
      maxChoices: election.maxChoices,
      rule: election.rule,
    },
    present: options.present,
    majority: "simple",
  };
}

type SecretBallots = Pick<VoteInput, (typeof SECRET_BALLOT_KEYS)[number]>;

/**
 * A secret vote counted in the console counts nothing until the Mesa picks
 * how the room follows it, so no count it cannot see is recorded or later
 * reaches the screen all at once: its ballots back at zero. The same
 * object when they already are (the form writes only on a change).
 */
export function sessionPendingTallyVote<T extends SecretBallots>(vote: T): T {
  if (SECRET_BALLOT_KEYS.every((key) => (vote[key] ?? 0) === 0)) return vote;
  const next = { ...vote };
  for (const key of SECRET_BALLOT_KEYS) next[key] = 0;
  return next;
}

/**
 * The console's POSTs of the count (POST .../live-tally), latest wins: one
 * at a time, in order, and a push made while one is in flight replaces any
 * other still waiting, so a slow network sends the newest count next
 * instead of every count it fell behind on. The null that ends a count
 * still goes after the POST in flight, never before it: a count sent after
 * it would put it back on screen. A failed POST is dropped; the next push
 * sends again.
 */
export function latestTallySender(
  send: (tally: LiveTally | null) => Promise<unknown>,
): (tally: LiveTally | null) => void {
  let latest: LiveTally | null = null;
  /** A push not sent yet (the latest one). */
  let waiting = false;
  /** A POST is in flight, or about to be. */
  let running = false;

  async function drain(): Promise<void> {
    running = true;
    while (waiting) {
      waiting = false;
      try {
        await send(latest);
      } catch {
        // Dropped: the next push (or the form's repeat) sends it again.
      }
    }
    running = false;
  }

  return (tally) => {
    latest = tally;
    waiting = true;
    if (!running) void drain();
  };
}

/**
 * Whether the form's 15 s repeat of the count goes now (VoteFields): not
 * while the console is saving something, most likely this very vote, whose
 * result a repeat landing after it would cover again until the form's null
 * arrives; but never two repeats in a row, so a request that hangs does not
 * let the server forget the count (LIVE_TALLY_TTL_MS).
 */
export function sessionTallyRepeatDue(options: {
  busy: boolean;
  skippedLast: boolean;
}): boolean {
  return !options.busy || options.skippedLast;
}

/**
 * Whether the Mesa may switch how the room follows the count: never from
 * «Al final, con el resultado» to «En directo» once ballots are entered,
 * which would put them on screen before the result. From live to the end
 * hides what was already shown, so it is always allowed.
 */
export function sessionRevealAllowed(
  from: LiveTallyReveal | null,
  to: LiveTallyReveal,
  ballots: number,
): boolean {
  return !(from === "end" && to === "live" && ballots > 0);
}
