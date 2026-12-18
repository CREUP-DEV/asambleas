import type {
  AssemblySettings,
  Majority,
  VoteMethod,
  VoteResult,
} from "../constants/domain";
import { VOTE_METHODS } from "../constants/domain";
import { ASSEMBLY_TYPES, type AssemblyType } from "../constants/assemblyTypes";

/**
 * The methods a vote form offers in an assembly of this type, in the order
 * of `methods`: the voting portal only in an AGET (a telematic assembly;
 * the others vote in the room), and assent only when the form takes it.
 * Every vote form asks this, the console's and the control sheet's alike.
 * The server takes any method: this is what the forms offer.
 */
export function voteMethodsFor(
  type: AssemblyType | null | undefined,
  options: { assent?: boolean; methods?: readonly VoteMethod[] } = {},
): VoteMethod[] {
  const { assent = true, methods = VOTE_METHODS } = options;
  return methods.filter(
    (method) =>
      (method !== "portal" || type === ASSEMBLY_TYPES.AGET) &&
      (method !== "assent" || assent),
  );
}

/**
 * The method a vote form starts on (ENM-12): assent for the final vote of
 * minutes (approved by assent, docs/proceso-asambleas.md), the voting portal
 * in an AGET (it votes on the portal after its oral session), else a show
 * of hands; each only when the form offers it (`offered`, from
 * voteMethodsFor), falling back to the next, then to the first offered.
 * Never the last method used: that would carry a secret vote over.
 */
export function defaultVoteMethod(
  type: AssemblyType | null | undefined,
  offered: readonly VoteMethod[],
  options: { documentKind?: string | null } = {},
): VoteMethod {
  const preferred: VoteMethod[] = [];
  if (options.documentKind === "minutes") preferred.push("assent");
  if (type === ASSEMBLY_TYPES.AGET) preferred.push("portal");
  preferred.push("show_of_hands");
  return (
    preferred.find((method) => offered.includes(method)) ??
    offered[0] ??
    "show_of_hands"
  );
}

/**
 * The counts of a vote (user's decision of 2026-11-19): in favour, against
 * and abstentions in a vote by show of hands, roll call or the portal; in
 * favour, against, blank and invalid in a secret one, where a blank ballot
 * is how a voter abstains. `notCast` are the members present who cast
 * nothing, in any method.
 */
export interface VoteCounts {
  inFavor: number;
  against: number;
  abstentions: number;
  blank?: number;
  invalid?: number;
  /** Members present who cast nothing (votos no emitidos). */
  notCast?: number;
  /** Members present with vote; required when the denominator is "present". */
  present?: number | null;
}

/** What a voter may cast: every count but those who cast nothing. */
export type BallotKey =
  | "inFavor"
  | "against"
  | "abstentions"
  | "blank"
  | "invalid";

/** Blank and invalid ballots only exist in a secret vote. */
export const SECRET_BALLOT_KEYS = [
  "inFavor",
  "against",
  "blank",
  "invalid",
] as const satisfies readonly BallotKey[];
/** A vote by show of hands, roll call or the portal: no blank, no invalid. */
export const OPEN_BALLOT_KEYS = [
  "inFavor",
  "against",
  "abstentions",
] as const satisfies readonly BallotKey[];

/** The ballots a method takes; assent takes none. */
export function ballotKeysOf(method: VoteMethod): readonly BallotKey[] {
  if (method === "assent") return [];
  return method === "secret" ? SECRET_BALLOT_KEYS : OPEN_BALLOT_KEYS;
}

/** The counts a method does not take, which must stay at zero. */
export function foreignBallotKeys(method: VoteMethod): BallotKey[] {
  if (method === "assent") return [];
  const own = new Set<BallotKey>(ballotKeysOf(method));
  return (
    ["inFavor", "against", "abstentions", "blank", "invalid"] as const
  ).filter((key) => !own.has(key));
}

/** Every ballot cast: in favour, against, abstentions, blank and invalid. */
export function ballotsCast(
  counts: Pick<VoteCounts, "inFavor" | "against" | "abstentions"> &
    Partial<Pick<VoteCounts, "blank" | "invalid">>,
): number {
  return (
    counts.inFavor +
    counts.against +
    counts.abstentions +
    (counts.blank ?? 0) +
    (counts.invalid ?? 0)
  );
}

/** The members present who cast nothing: null without a base. */
export function notCastOf(
  present: number | null | undefined,
  cast: number,
): number | null {
  return present == null ? null : Math.max(0, present - cast);
}

/**
 * The counts to show, in order: in favour, against, then abstentions (a
 * secret vote: blank), invalid ballots and those who cast nothing only when
 * there were any. A count the method does not take shows only if a vote
 * stores one.
 */
export function shownVoteCounts(
  vote: Pick<VoteCounts, "inFavor" | "against" | "abstentions"> &
    Partial<Pick<VoteCounts, "blank" | "invalid" | "notCast">> & {
      method: VoteMethod;
    },
): { key: BallotKey | "notCast"; value: number }[] {
  const secret = vote.method === "secret";
  const rows: { key: BallotKey | "notCast"; value: number }[] = [
    { key: "inFavor", value: vote.inFavor },
    { key: "against", value: vote.against },
  ];
  const abstentions = vote.abstentions;
  const blank = vote.blank ?? 0;
  if (secret) {
    rows.push({ key: "blank", value: blank });
    if (abstentions > 0) rows.push({ key: "abstentions", value: abstentions });
  } else {
    rows.push({ key: "abstentions", value: abstentions });
    if (blank > 0) rows.push({ key: "blank", value: blank });
  }
  if ((vote.invalid ?? 0) > 0) {
    rows.push({ key: "invalid", value: vote.invalid ?? 0 });
  }
  if ((vote.notCast ?? 0) > 0) {
    rows.push({ key: "notCast", value: vote.notCast ?? 0 });
  }
  return rows;
}

/**
 * The i18n key of a one-line count text: `key` («A favor 10 · En contra 2
 * · Abstenciones 3») or, for a secret vote, `secretKey`, which names the
 * blank ballots instead. Both take inFavor, against, abstentions and blank.
 * Both keys are written whole (ARQ-37), so a check of the keys in use sees
 * them.
 */
export function voteTextKey<K extends string>(
  method: VoteMethod,
  key: K,
  secretKey: K,
): K {
  return method === "secret" ? secretKey : key;
}

/**
 * The third figure of a short «favor / contra / x» line: abstentions, or
 * the blank ballots of a secret vote.
 */
export function thirdCount(
  vote: Pick<VoteCounts, "abstentions"> &
    Partial<Pick<VoteCounts, "blank">> & { method: VoteMethod },
): number {
  return vote.method === "secret" ? (vote.blank ?? 0) : vote.abstentions;
}

export interface VoteOutcome {
  result: VoteResult | "tie";
  /** Votes needed to approve under the chosen majority and denominator. */
  threshold: number;
  denominator: number;
  /** Counts that do not add up (more votes than present members). */
  inconsistent: boolean;
}

/**
 * Votes in favour needed under an absolute (more than half) or two-thirds
 * (at least two thirds) majority of `denominator`. A simple majority has no
 * fixed figure: more in favour than against.
 */
export function majorityThreshold(
  majority: Exclude<Majority, "simple">,
  denominator: number,
): number {
  return majority === "absolute"
    ? Math.floor(denominator / 2) + 1
    : Math.ceil((denominator * 2) / 3);
}

/**
 * Computes the result of a vote.
 * - simple: more in favor than against;
 * - absolute: more than half of the denominator;
 * - two_thirds: at least two thirds of the denominator.
 * The denominator is the valid votes cast (in favor + against + abstentions
 * + blank: invalid ballots and those who cast nothing are out; user's
 * decision of 2026-11-19) or the members present, depending on the
 * assembly settings.
 */
export function computeVoteOutcome(
  counts: VoteCounts,
  majority: Majority,
  settings: Pick<AssemblySettings, "denominator" | "tieRule">,
): VoteOutcome {
  const valid =
    counts.inFavor + counts.against + counts.abstentions + (counts.blank ?? 0);
  const cast = valid + (counts.invalid ?? 0);
  const usePresent =
    settings.denominator === "present" && counts.present != null;
  const denominator = usePresent ? counts.present! : valid;
  const inconsistent = counts.present != null && cast > counts.present;

  if (majority === "simple") {
    const threshold = counts.against + 1;
    if (counts.inFavor === counts.against) {
      return {
        result: settings.tieRule === "repeat" ? "tie" : "rejected",
        threshold,
        denominator,
        inconsistent,
      };
    }
    return {
      result: counts.inFavor > counts.against ? "approved" : "rejected",
      threshold,
      denominator,
      inconsistent,
    };
  }

  const threshold = majorityThreshold(majority, denominator);
  return {
    result:
      denominator > 0 && counts.inFavor >= threshold ? "approved" : "rejected",
    threshold,
    denominator,
    inconsistent,
  };
}

/** What a rejected vote fell short of (rejectionBase). */
export interface RejectionBase {
  /** Votes in favour its majority needed. */
  threshold: number;
  /** What they are counted over. */
  denominator: number;
  /** The members present the vote stores, or the valid votes. */
  of: "present" | "valid_votes";
}

/**
 * What a rejected vote fell short of (ENM-6, user's decision of
 * 2026-12-08), for the line a document's PDF prints under its title: the
 * votes in favour its majority needed and the base, as computeVoteOutcome
 * reads the assembly's denominator (the members present the vote stores,
 * else the valid votes). Null for a simple majority, which has no fixed
 * figure, for a base under 2, and when the counts would not reject under
 * the current setting (it changed after the vote): the line then names only
 * the majority.
 */
export function rejectionBase(
  vote: VoteCounts & {
    method: VoteMethod;
    majority: Majority;
    result: VoteResult;
  },
  settings: Pick<AssemblySettings, "denominator">,
): RejectionBase | null {
  if (
    vote.result !== "rejected" ||
    vote.method === "assent" ||
    vote.majority === "simple"
  ) {
    return null;
  }
  const outcome = computeVoteOutcome(vote, vote.majority, {
    denominator: settings.denominator,
    tieRule: "rejected",
  });
  if (outcome.result !== "rejected" || outcome.denominator < 2) return null;
  return {
    threshold: outcome.threshold,
    denominator: outcome.denominator,
    of:
      settings.denominator === "present" && vote.present != null
        ? "present"
        : "valid_votes",
  };
}
