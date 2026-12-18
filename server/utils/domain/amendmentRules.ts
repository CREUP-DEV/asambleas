import type { amendmentRelations, AmendmentMeta } from "../../db/schema";
import type {
  AcceptanceDecision,
  AcceptanceRole,
  AcceptedAmendmentRule,
  AdmissionStatus,
  AmendmentKind,
  AmendmentStatus,
  ApprovalMethod,
  AssemblySettings,
  Majority,
} from "../../../shared/constants/domain";
import type {
  AmendmentCapabilities,
  AmendmentAdmissionDto,
  AmendmentOutcomeDto,
  ApprovalWarnings,
  RelationDto,
  VoteInput,
} from "../../../shared/types/api";
import type { AmendmentOp, Block } from "../../../shared/types/content";
import {
  amendmentCodeSeq,
  formatAmendmentCode,
} from "../../../shared/utils/amendmentCode";
import {
  positionKey,
  validateOps,
  type OpError,
} from "../../../shared/utils/content/ops";
import {
  computeVoteOutcome,
  type VoteCounts,
  type VoteOutcome,
} from "../../../shared/utils/votes";
import { amendmentsMeet } from "../../../shared/utils/content/passages";
import {
  authorsApproval,
  isPendingLateSource,
  awaitsPartyAnswer,
  awaitsValidation,
  isAmendmentPublishable,
  positionBlocker,
  unopenSourceReason,
  unopenSourcesMessage,
  validationReopenBlocker,
} from "./reviewState";

/**
 * Pure amendment helpers (part of amendments.ts, MAN-11): the stored meta,
 * the messages several flows share, operations and codes, capabilities,
 * vote inputs and approval warnings. A rules module (ARQ-29): it imports at
 * runtime only shared/ and other rules modules (rulesImports.test.ts), so
 * no database, no h3 and no package. What refuses a request with these
 * rules (`mainAuthorOrFail`, `evaluateVoteInput`) is a guard of
 * amendmentContext.ts, and a fresh id comes from the caller (`newId`).
 */

/**
 * Amendment metadata as stored. `presentingMemberId` is the main author
 * (AmendmentDto.mainAuthorId): it drives memberSeq and the code, and answers
 * the transactionals proposed over the amendment.
 */
export interface StoredAmendmentMeta extends AmendmentMeta {
  presentingMemberId?: string;
  /**
   * A transactional presented by a member (never the Mesa in session): the
   * member that presented it, whatever its authors become. When it presents
   * the document, presenting it is its answer (proposingPresenterOf, user's
   * decision of 2026-11-21).
   */
  proposerMemberId?: string;
}

/** Response of POST .../amendments/[amendment]/outcome. */
export type AmendmentOutcomeResult = AmendmentOutcomeDto;
/** Response of POST .../amendments/admission. */
export type AmendmentAdmissionResult = AmendmentAdmissionDto;

/** 409 on a transactional its main authors have not all accepted yet. */
export const AWAITS_AUTHORS_MESSAGE =
  "Los autores principales de las enmiendas que sustituye todavía no han aceptado esta transaccional";

/**
 * 409 when deciding a transactional some of whose parents are late and still
 * waiting for the assembly's admission: the Mesa decides that first (user's
 * decision of 2026-11-19), since not admitting one may make it lapse.
 */
export const AWAITS_ADMISSION_MESSAGE =
  "Alguna de las enmiendas que agrupa esta transaccional está fuera de plazo y la asamblea todavía no ha decidido si la admite. Decide primero su admisión";

/** Whether any of a transactional's parents waits for its admission. */
export function sourcesAwaitAdmission(
  sources: Parameters<typeof isPendingLateSource>[0][],
): boolean {
  return sources.some(isPendingLateSource);
}

/** 409 when accepting a transactional that can no longer go through. */
export const CLOSED_SOURCES_MESSAGE =
  "Alguna de las enmiendas que agrupa esta transaccional ya está decidida o la sustituye otra transaccional: ya no se puede aceptar";

/**
 * Whether every amendment a transactional groups is still open (presented,
 * admitted, undecided: unopenSourceReason), so it can still replace them.
 */
export function sourcesAreOpen(
  sources: Parameters<typeof unopenSourceReason>[0][],
): boolean {
  return sources.every((source) => unopenSourceReason(source) === null);
}

export function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

export function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

// Pure helpers ---------------------------------------------------------------

/** Ids of the new blocks an amendment inserts. */
export function insertedBlockIds(ops: AmendmentOp[]): string[] {
  return ops.flatMap((op) =>
    op.op === "insert" ? op.blocks.map((block) => block.id) : [],
  );
}

/**
 * Gives a fresh id to every inserted block whose id is already used by the
 * base, by another amendment of the document (`takenIds`) or earlier in the
 * same operations. Operations only anchor to base blocks, so nothing else
 * refers to these ids.
 */
export function reIdInsertedBlocks(
  ops: AmendmentOp[],
  base: Block[],
  takenIds: Iterable<string>,
  newId: () => string,
): AmendmentOp[] {
  const taken = new Set<string>([
    ...base.map((block) => block.id),
    ...takenIds,
  ]);
  return ops.map((op) => {
    if (op.op !== "insert") return op;
    return {
      ...op,
      blocks: op.blocks.map((block) => {
        if (!taken.has(block.id)) {
          taken.add(block.id);
          return block;
        }
        let id = newId();
        while (taken.has(id)) id = newId();
        taken.add(id);
        return { ...block, id };
      }),
    };
  });
}

/**
 * Re-ids inserted blocks and validates the operations against the base.
 * An amendment needs at least one, which `validateOps` reports as "empty".
 */
export function prepareAmendmentOps(input: {
  ops: AmendmentOp[];
  base: Block[];
  takenIds: Iterable<string>;
  /** Ids for inserted blocks that clash (the caller's `cuid`). */
  newId: () => string;
}): { ops: AmendmentOp[]; errors: OpError[] } {
  const ops = reIdInsertedBlocks(
    input.ops,
    input.base,
    input.takenIds,
    input.newId,
  );
  return { ops, errors: validateOps(input.base, ops) };
}

/** Sort key by position in the base. */
export function amendmentSortKey(ops: AmendmentOp[], base: Block[]): number {
  return ops.length > 0 ? positionKey(ops, base) : base.length;
}

/**
 * The parties of a new transactional: one acceptance per distinct main
 * author of the amendments it would replace (role "author"). The document's
 * presenter is not a party unless it is one of them. The creator's own
 * member accepts at once.
 */
export function buildAcceptanceParties(
  sourceMainAuthorIds: (string | null)[],
  creatorMemberId: string | null,
): { memberId: string; role: "author"; accepted: boolean }[] {
  return unique(
    sourceMainAuthorIds.filter((id): id is string => id !== null),
  ).map((memberId) => ({
    memberId,
    role: "author",
    accepted: memberId === creatorMemberId,
  }));
}

/**
 * "T{n}" with n = the highest "T" number ever given in the document + 1, so
 * a number once taken (by a transactional withdrawn or deleted since) is
 * never given again. `takenCodes` are every code the document's amendments
 * hold or held (takenAmendmentCodes); a draft has none.
 */
export function nextTransactionalCode(
  takenCodes: Iterable<string | null>,
): string {
  const taken = new Set<string>();
  let max = 0;
  for (const code of takenCodes) {
    if (code === null) continue;
    taken.add(code);
    max = Math.max(max, amendmentCodeSeq(code, "T") ?? 0);
  }
  let n = max + 1;
  while (taken.has(formatAmendmentCode("T", n))) n += 1;
  return formatAmendmentCode("T", n);
}

/**
 * Which sources a transactional that replaces them now turns `transacted`,
 * or why it cannot: every source must still be open (presented, admitted or
 * late awaiting admission, undecided), or the message of
 * unopenSourcesMessage says what is missing. A late one still waiting for
 * the assembly is left out: it is replaced once admitted
 * (decideAmendmentAdmission), never before.
 * With `allowTransacted` (approving a transactional presented under the
 * earlier rule, which replaced its sources only on approval) one already
 * `transacted` is left as it is.
 */
export function sourcesToReplace(
  sources: (Parameters<typeof unopenSourceReason>[0] & { id: string })[],
  allowTransacted = false,
): { ids: string[] } | { message: string } {
  const skipped = (source: { status: AmendmentStatus }) =>
    allowTransacted && source.status === "transacted";
  const blocking = sources.filter(
    (source) => !skipped(source) && unopenSourceReason(source) !== null,
  );
  if (blocking.length > 0) {
    return { message: unopenSourcesMessage(blocking)! };
  }
  return {
    ids: sources
      .filter((source) => !skipped(source) && !isPendingLateSource(source))
      .map((source) => source.id),
  };
}

/**
 * Whether two of these transactionals group the same amendment: validating
 * both at once would make both replace it, so the Secretaría validates one
 * (the other is then closed).
 */
export function transactionalsShareSources(
  sourceMap: ReadonlyMap<string, readonly string[]>,
  ids: readonly string[],
): boolean {
  const seen = new Set<string>();
  for (const id of new Set(ids)) {
    for (const sourceId of new Set(sourceMap.get(id) ?? [])) {
      if (seen.has(sourceId)) return true;
      seen.add(sourceId);
    }
  }
  return false;
}

/**
 * Authors requested by a draft update. The actor's member is always kept
 * (AmendmentDraftBody): a co-author editing someone else's draft sends the
 * other authors only and must not drop out of it. Moderators presenting on
 * behalf of a member, and actors who are not authors, are left as sent.
 */
export function requestedDraftAuthorIds(input: {
  authorMemberIds: string[] | undefined;
  onBehalfOfMemberId: string | null | undefined;
  actorMemberId: string | null;
  presentingMemberId: string | undefined;
  currentAuthorIds: string[];
}): string[] | undefined {
  const { authorMemberIds, actorMemberId } = input;
  if (
    authorMemberIds === undefined ||
    input.onBehalfOfMemberId ||
    !actorMemberId ||
    actorMemberId === input.presentingMemberId ||
    !input.currentAuthorIds.includes(actorMemberId)
  ) {
    return authorMemberIds;
  }
  return unique([...authorMemberIds, actorMemberId]);
}

/**
 * Authors a non-moderator may not add to a transactional: anyone but the
 * actor's member, its current authors and the members involved (the authors
 * of the amendments it replaces and the document's main presenter), as when
 * it is created. An executive area always passes (`executiveIds`), whoever
 * asks: an account that does not see the areas names them by their real
 * ids, and refusing the ones that are not involved would tell it which area
 * presented what it groups.
 */
export function unauthorizedTransactionalAuthors(
  nextAuthorIds: string[],
  input: {
    actorMemberId: string | null;
    currentAuthorIds: string[];
    partyMemberIds: (string | null)[];
    executiveIds?: ReadonlySet<string>;
  },
): string[] {
  const allowed = new Set<string | null>([
    input.actorMemberId,
    ...input.currentAuthorIds,
    ...input.partyMemberIds,
  ]);
  return nextAuthorIds.filter(
    (id) => !allowed.has(id) && !input.executiveIds?.has(id),
  );
}

export interface CapabilityInput {
  status: AmendmentStatus;
  admission: AdmissionStatus;
  approvalMethod: ApprovalMethod | null;
  isAuthor: boolean;
  /**
   * The actor acts for one of the document's presenters (main or
   * co-presenter), any of whom answers its amendments.
   */
  isPresenter: boolean;
  moderate: boolean;
  review: boolean;
  actorMemberId: string | null;
  /** The parties of a transactional: rows with the role "author". */
  acceptances: { memberId: string; decision: AcceptanceDecision }[];
  validatedAt: Date | null;
  publishedAt: Date | null;
  /**
   * For a transactional, the answer of its main authors (authorsApproval):
   * the Secretaría validates it only once they all accepted it.
   */
  authorsApproval?: AcceptanceDecision | null;
  /** The document's rule for accepted amendments. */
  rule: AcceptedAmendmentRule;
  /** The main presenter reads it once validated (answersOnValidation). */
  presenterSeesValidated?: boolean;
  /**
   * For a transactional, whether everything it groups is still open
   * (sourcesAreOpen): once one of them is decided or replaced by another
   * transactional, nobody is asked to accept it any more.
   */
  sourcesOpen?: boolean;
  /**
   * The document's final vote is recorded (documentVoted): nothing about
   * its amendments changes any more, except publishing them.
   */
  voted?: boolean;
  /** For validationReopenBlocker; absent reads as not reopenable. */
  kind?: AmendmentKind;
  late?: boolean;
  /** The assembly is closed: nothing goes back to review. */
  assemblyClosed?: boolean;
  /** A transactional groups it: it never goes back to review. */
  grouped?: boolean;
  /** documentAmendable(document); absent reads as false (no `revise`). */
  documentAmendable?: boolean;
  /**
   * The actor acts for the main author of this amendment (real ids): only
   * then may an author withdraw it (UXM-14) or include amendments in a
   * transactional. Absent reads as false.
   */
  actsForMainAuthor?: boolean;
  /** An inclusion in this transactional is open (pending_parties or pending_validation). */
  openRevision?: boolean;
}

/** 403 to a co-author withdrawing: only the main author or the Mesa may. */
export const WITHDRAW_MAIN_AUTHOR_MESSAGE =
  "Solo el autor principal o la Mesa pueden retirar la enmienda";

/** 409 to an author withdrawing what withdrawNeedsMesa keeps for the Mesa. */
export const REPLACED_SOURCES_WITHDRAW_MESSAGE =
  "Esta transaccional ya sustituye a enmiendas de otros miembros: pide a la Mesa que la retire";

/**
 * Whether only the Mesa may withdraw this amendment: a transactional that
 * already replaced what it groups (validated, or the Mesa's, and accepted by
 * every main author; its sources are `transacted` for good, withdrawing it
 * never brings them back) and stands in for amendments of members other
 * than the actor's. Their main authors agreed to it, not to dropping their
 * amendments from the debate, so one author alone cannot withdraw it. One
 * whose parties are all the actor's member stays the author's to withdraw,
 * and one not in force yet too (withdrawing it leaves its sources open).
 */
export function withdrawNeedsMesa(input: {
  authorsApproval?: AcceptanceDecision | null;
  validatedAt: Date | null;
  actorMemberId: string | null;
  /** The parties of a transactional: rows with the role "author". */
  acceptances: { memberId: string }[];
}): boolean {
  return (
    input.authorsApproval === "accepted" &&
    input.validatedAt !== null &&
    input.acceptances.some((party) => party.memberId !== input.actorMemberId)
  );
}

/**
 * Whether withdrawing (or lapsing) this amendment settles a transactional in
 * force: validated and accepted by every main author, so the amendments it
 * replaced are `transacted` for good and stay so. Read on the locked row and
 * its locked parties. Its withdrawal, by an author (withdrawAmendment) or by
 * the Mesa from the console (recordAmendmentOutcome), and its lapse, by the
 * Mesa from the console or in bulk (recordAmendmentOutcome), record
 * `replacedSources` on amendment_withdrawn or amendment_lapsed when it did
 * replace some of its sources (transactedSourceIds), and their authors are
 * told in their news, never by email (news.ts, isReplacingClosure).
 */
export function replacesSourcesNow(
  kind: AmendmentKind,
  validatedAt: Date | null,
  parties: { role: AcceptanceRole; decision: AcceptanceDecision }[],
): boolean {
  return (
    kind === "transactional" &&
    validatedAt !== null &&
    authorsApproval({ kind, acceptances: parties }) === "accepted"
  );
}

/**
 * The amendments a transactional in force (replacesSourcesNow) did replace:
 * its sources that are `transacted`, read on their locked rows. A late one
 * still waiting for admission stays `submitted` (sourcesToReplace), and one
 * presented under the earlier rule replaced nothing before its approval, so
 * the withdrawal or the lapse records `replacedSources` and
 * `replacedSourceIds` only when this is not empty, and only these
 * amendments' authors are told (news.ts).
 */
export function transactedSourceIds(
  sourceIds: readonly string[],
  rows: readonly { id: string; status: AmendmentStatus }[],
): string[] {
  const ids = new Set(sourceIds);
  return rows
    .filter((row) => ids.has(row.id) && row.status === "transacted")
    .map((row) => row.id);
}

/**
 * What the actor may do with an amendment. Once the document is voted only
 * publishing is left (docs/api.md, "After the final vote").
 */
export function amendmentCapabilities(
  input: CapabilityInput,
): AmendmentCapabilities {
  const open = !input.voted;
  const draft = open && input.status === "draft";
  const submitted = open && input.status === "submitted";
  return {
    validate: open && input.review && awaitsValidation(input),
    publish: input.review && isAmendmentPublishable(input),
    unvalidate:
      open &&
      input.review &&
      !input.assemblyClosed &&
      !input.grouped &&
      input.kind !== undefined &&
      validationReopenBlocker({
        status: input.status,
        validatedAt: input.validatedAt,
        kind: input.kind,
        late: input.late ?? false,
        admission: input.admission,
      }) === null,
    edit: input.isAuthor && draft,
    submit: input.isAuthor && draft,
    // Only the main author withdraws (user's decision of 2026-12-11,
    // UXM-14); an author that is also the Mesa may, as from the console.
    withdraw:
      input.isAuthor &&
      submitted &&
      (input.moderate ||
        (input.actsForMainAuthor === true && !withdrawNeedsMesa(input))),
    accept: awaitsPartyAnswer({
      status: input.status,
      memberId: input.actorMemberId,
      parties: input.acceptances,
      sourcesOpen: input.sourcesOpen !== false,
      voted: Boolean(input.voted),
    }),
    position:
      (input.isPresenter || input.moderate) &&
      positionBlocker(input, input.rule, input.voted) === null,
    moderate: input.moderate,
    review: input.review,
    // The rule of proposeTransactionalRevision, which re-checks it (and
    // the open inclusion under its lock).
    revise:
      submitted &&
      input.kind === "transactional" &&
      input.documentAmendable === true &&
      !input.assemblyClosed &&
      !input.openRevision &&
      canReviseTransactional({
        moderate: input.moderate,
        review: input.review,
        actsForMainAuthor: input.actsForMainAuthor === true,
      }),
  };
}

/**
 * Approved amendments this one now shares a passage with (amendmentsMeet:
 * the Mesa words it, or a deletion wins) and live "incompatible" links.
 */
export function computeApprovalWarnings(
  target: { id: string; ops: AmendmentOp[] },
  approved: { id: string; ops: AmendmentOp[] }[],
  incompatibleIds: string[],
): ApprovalWarnings {
  return {
    overlapsWithApproved: approved
      .filter((other) => other.id !== target.id)
      .filter((other) => amendmentsMeet(target.ops, other.ops))
      .map((other) => other.id),
    incompatible: unique(incompatibleIds.filter((id) => id !== target.id)),
  };
}

export function voteCounts(vote: VoteInput): Required<
  Omit<VoteCounts, "present">
> & {
  present: number | null;
} {
  return {
    inFavor: vote.inFavor ?? 0,
    against: vote.against ?? 0,
    abstentions: vote.abstentions ?? 0,
    blank: vote.blank ?? 0,
    invalid: vote.invalid ?? 0,
    notCast: vote.notCast ?? 0,
    present: vote.present ?? null,
  };
}

/**
 * Computes a vote with `computeVoteOutcome`, under the vote's majority or
 * else `defaultMajority`; assent passes with no counts. The outcome may be a
 * tie or inconsistent: `evaluateVoteInput` (amendmentContext.ts) refuses
 * those.
 */
export function voteInputOutcome(
  vote: VoteInput,
  settings: Pick<AssemblySettings, "denominator" | "tieRule">,
  defaultMajority: Majority = "simple",
): { majority: Majority; outcome: VoteOutcome } {
  const majority = vote.majority ?? defaultMajority;
  // Assent carries no counts: nobody objected, so it passes (as in the
  // document final vote, evaluateFinalVote).
  if (vote.method === "assent") {
    return {
      majority,
      outcome: {
        result: "approved",
        threshold: 0,
        denominator: 0,
        inconsistent: false,
      },
    };
  }
  return {
    majority,
    outcome: computeVoteOutcome(voteCounts(vote), majority, settings),
  };
}

/** Hides payloads that would reveal proponent positions to those who cannot see them. */
export function redactAmendmentEventPayload(
  type: string,
  payload: Record<string, unknown>,
  positionsVisible: boolean,
): Record<string, unknown> {
  return type === "position_changed" && !positionsVisible ? {} : payload;
}

// Mappers ------------------------------------------------------------------

export function toRelationDto(
  row: typeof amendmentRelations.$inferSelect,
): RelationDto {
  return {
    id: row.id,
    fromId: row.fromId,
    toId: row.toId,
    kind: row.kind,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
  };
}

export function readMeta(row: {
  meta: AmendmentMeta | null;
}): StoredAmendmentMeta {
  return (row.meta ?? {}) as StoredAmendmentMeta;
}

/**
 * Who may propose including amendments in an existing transactional (user's
 * decision of 2026-11-19): its main author (who proposed it), the Mesa and
 * the Secretaría (amendment:review). amendmentCapabilities offers
 * `can.revise` with it, so the button and the endpoint share one rule.
 */
export function canReviseTransactional(input: {
  moderate: boolean;
  review: boolean;
  actsForMainAuthor: boolean;
}): boolean {
  return input.moderate || input.review || input.actsForMainAuthor;
}
