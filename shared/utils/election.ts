import type {
  AssemblySettings,
  DocumentKind,
  VoteMethod,
} from "../constants/domain";
import { majorityThreshold } from "./votes";

/**
 * An election in an agenda item's vote (user's decisions of 2026-11-21):
 * candidates, the posts to fill (`posts`, the most candidates that may be
 * elected), the most candidates each ballot may mark (`maxChoices`, not
 * necessarily the posts) and the rule, set per vote because the bodies
 * differ:
 * - `absolute_runoff`: as the regulations of the CAS and the CAI, elected
 *   in the first round whoever reaches the absolute majority of the votes
 *   cast, up to the posts; the posts left go to a second round between the
 *   most voted of the rest (twice as many as posts left), by simple
 *   majority, which the Mesa holds as a new vote;
 * - `simple`: the most voted, up to the posts;
 * - `absolute_two_fifths`: elected in the first round whoever reaches the
 *   absolute majority, up to the posts; the posts left go to a second
 *   round among the candidates not elected, `two_fifths`, where whoever
 *   reaches two fifths of the votes cast is elected; a post still unfilled
 *   is left to the Mesa (electionLeftToMesa; user's decision of
 *   2026-11-21, the CEA's election).
 * A tie at the last post leaves it unfilled for the Mesa to decide.
 */
export const ELECTION_RULES = [
  "absolute_runoff",
  "simple",
  "absolute_two_fifths",
  "two_fifths",
] as const;
export type ElectionRule = (typeof ELECTION_RULES)[number];

/** The most candidates an election takes. */
export const ELECTION_MAX_CANDIDATES = 30;
export const ELECTION_CANDIDATE_MAX_LENGTH = 120;

/**
 * Kinds of document an election chooses among: candidacies to an office and
 * an assembly's venues. Neither is voted by itself (DOCUMENT_KIND_DEFAULTS):
 * its agenda item's vote elects among them.
 */
export const ELECTION_DOCUMENT_KINDS = [
  "candidacy",
  "venue",
] as const satisfies readonly DocumentKind[];

export function isElectionDocumentKind(kind: string): boolean {
  return (ELECTION_DOCUMENT_KINDS as readonly string[]).includes(kind);
}

/**
 * A document an election point chooses among: a published candidacy or
 * venue, never one voted by itself (`voted`, stored before ENM-7), which
 * keeps its own final vote.
 */
export function isElectionEntry(document: {
  kind: string;
  status: string;
  voted?: boolean;
}): boolean {
  return (
    isElectionDocumentKind(document.kind) &&
    document.status === "published" &&
    !document.voted
  );
}

/**
 * Whether an election point chooses among venues only: its sub-items
 * holding an entry (isElectionEntry), else its own entries, are venues and
 * none a candidacy. A mixed point reads as one among candidacies.
 */
export function isVenueElectionPoint<
  D extends { kind: string; status: string; voted?: boolean },
>(
  itemId: string,
  items: readonly { id: string; parentId: string | null }[],
  documentsOf: (itemId: string) => readonly D[],
): boolean {
  const kinds = new Set<string>();
  for (const child of items) {
    if (child.parentId !== itemId) continue;
    for (const document of documentsOf(child.id)) {
      if (isElectionEntry(document)) kinds.add(document.kind);
    }
  }
  if (kinds.size === 0) {
    for (const document of documentsOf(itemId)) {
      if (isElectionEntry(document)) kinds.add(document.kind);
    }
  }
  return kinds.has("venue") && !kinds.has("candidacy");
}

/**
 * The methods an election takes (user's decisions of 2026-11-21 and
 * 2026-12-09): never registered; by assent only among the venues of a
 * venue point when a single one is left to choose (`candidates`, as the
 * Mesa records it), never among candidacies nor among several venues.
 */
export function electionMethodAllowed(
  method: VoteMethod,
  election: { venue: boolean; candidates: number },
): boolean {
  if (method === "roll_call") return false;
  if (method === "assent") return election.venue && election.candidates === 1;
  return true;
}

/**
 * The method an election starts on (user's decision of 2026-12-09): by
 * assent when a venue point has a single venue, as venues are normally
 * chosen; otherwise a secret ballot, which several venues and every
 * election among candidacies take. The Mesa may change it.
 */
export function defaultElectionMethod(election: {
  venue: boolean;
  candidates: number;
}): "assent" | "secret" {
  return electionMethodAllowed("assent", election) ? "assent" : "secret";
}

/**
 * An election by assent as recorded: its one candidate elected, no count,
 * no second round nor tie, one post and one mark per ballot.
 */
export function assentElectionRecord(input: ElectionInput): ElectionRecord {
  return {
    ...input,
    posts: 1,
    maxChoices: 1,
    counts: input.candidates.map(() => 0),
    ballots: 0,
    elected: input.candidates.length > 0 ? [0] : [],
    runoff: null,
    tie: false,
  };
}

/**
 * What titles an election entry's sub-item, «Candidatura: X», «Candidatura a
 * sede: X» or «Sede: X»: stripped, X is its name.
 */
export const ELECTION_ENTRY_TITLE_PREFIX =
  /^\s*(?:candidaturas?(?:\s+a\s+(?:la\s+)?sede)?|sedes?)\s*[:.\-–—]\s*/i;

/** An election as the Mesa records it. */
export interface ElectionInput {
  candidates: string[];
  /** Posts to fill: the most candidates that may be elected. */
  posts: number;
  /** The most candidates a ballot may mark. */
  maxChoices: number;
  rule: ElectionRule;
  /** Each candidate's votes, in order. */
  counts: number[];
  /** Ballots that marked at least one candidate. */
  ballots: number;
}

/** An election as recorded, with its result. */
export interface ElectionRecord extends ElectionInput {
  /** The candidates elected (their indexes), most voted first. */
  elected: number[];
  /** Those going to a second round; null when none is needed. */
  runoff: number[] | null;
  /** A tie at the last post left it unfilled. */
  tie: boolean;
}

export interface ElectionOutcome {
  elected: number[];
  runoff: number[] | null;
  tie: boolean;
  /** Votes a candidate needs under `absolute_runoff`; null otherwise. */
  threshold: number | null;
  denominator: number;
  /** More ballots than members present. */
  inconsistent: boolean;
  /** A post left unfilled in a round by two fifths: the Mesa decides. */
  leftToMesa: boolean;
}

/**
 * The result of an election. The votes cast are the ballots that marked
 * someone and the blank ones (invalid ones are out), or the members present
 * when the assembly counts majorities on them (`denominator`).
 */
export function computeElectionOutcome(
  election: Pick<ElectionInput, "counts" | "ballots" | "posts" | "rule">,
  rest: { blank: number; invalid: number; present: number | null },
  settings: Pick<AssemblySettings, "denominator">,
): ElectionOutcome {
  const cast = election.ballots + rest.blank;
  const denominator =
    settings.denominator === "present" && rest.present != null
      ? rest.present
      : cast;
  const inconsistent =
    rest.present != null && cast + rest.invalid > rest.present;
  const posts = Math.max(0, Math.min(election.posts, election.counts.length));
  const ranked = election.counts
    .map((count, index) => ({ count, index }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count || a.index - b.index);
  const threshold =
    election.rule === "absolute_runoff" ||
    election.rule === "absolute_two_fifths"
      ? majorityThreshold("absolute", denominator)
      : election.rule === "two_fifths"
        ? twoFifthsThreshold(denominator)
        : null;
  const qualifying =
    threshold === null
      ? ranked
      : ranked.filter((entry) => denominator > 0 && entry.count >= threshold);

  // The posts filled, leaving out a tie at the last one.
  let elected = qualifying.slice(0, posts);
  let tie = false;
  const next = qualifying[posts];
  const last = elected[elected.length - 1];
  if (last && next && next.count === last.count) {
    elected = elected.filter((entry) => entry.count > last.count);
    tie = true;
  }
  const electedIds = elected.map((entry) => entry.index);

  let runoff: number[] | null = null;
  const left = posts - electedIds.length;
  if (election.rule === "absolute_runoff" && left > 0 && !tie) {
    const rest = ranked.filter((entry) => !electedIds.includes(entry.index));
    const size = Math.max(2, left * 2);
    const cut = rest[size - 1];
    // Whoever ties with the last place of the second round goes too.
    const going = cut ? rest.filter((entry) => entry.count >= cut.count) : rest;
    runoff = going.length > 0 ? going.map((entry) => entry.index) : null;
  }
  if (election.rule === "absolute_two_fifths" && left > 0 && !tie) {
    // Every candidate not elected, the most voted first.
    const going = election.counts
      .map((count, index) => ({ count, index }))
      .filter((entry) => !electedIds.includes(entry.index))
      .sort((a, b) => b.count - a.count || a.index - b.index);
    runoff = going.length > 0 ? going.map((entry) => entry.index) : null;
  }
  return {
    elected: electedIds,
    runoff,
    tie,
    threshold,
    denominator,
    inconsistent,
    leftToMesa: election.rule === "two_fifths" && !tie && left > 0,
  };
}

/**
 * An election as `votes.election` may hold it: one recorded before the
 * posts were set apart from the marks per ballot (2026-11-21) has no
 * `posts`, and then its posts were its `maxChoices`.
 */
export type StoredElectionRecord = Omit<ElectionRecord, "posts"> & {
  posts?: number;
};

/** Votes that make two fifths of `denominator` (at least two fifths). */
export function twoFifthsThreshold(denominator: number): number {
  return Math.ceil((denominator * 2) / 5);
}

/**
 * The rule of the second round an election's first round leads to: two
 * fifths after `absolute_two_fifths`, a simple majority otherwise.
 */
export function electionRunoffRule(rule: ElectionRule): ElectionRule {
  return rule === "absolute_two_fifths" ? "two_fifths" : "simple";
}

/**
 * A second round by two fifths that left a post unfilled without a tie:
 * the Mesa decides what to do (user's decision of 2026-11-21).
 */
export function electionLeftToMesa(
  election: Pick<
    ElectionRecord,
    "rule" | "elected" | "tie" | "posts" | "candidates"
  >,
): boolean {
  return (
    election.rule === "two_fifths" &&
    !election.tie &&
    election.elected.length <
      Math.min(election.posts, election.candidates.length)
  );
}

/** A stored election with its posts (StoredElectionRecord). */
export function electionWithPosts(
  election: StoredElectionRecord,
): ElectionRecord {
  return { ...election, posts: election.posts ?? election.maxChoices };
}
