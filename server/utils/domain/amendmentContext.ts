import { fail } from "../core/http";
import { getRouterParam, type H3Event } from "h3";
import { and, asc, eq, inArray, ne, type SQL } from "drizzle-orm";
import { db } from "../../db";
import type { Executor, Tx } from "../../db/types";
import { amendments, documentVersions, members } from "../../db/schema";
import type {
  AcceptedAmendmentRule,
  AssemblySettings,
  Majority,
} from "../../../shared/constants/domain";
import {
  DOCUMENT_VOTED_REASON,
  VOTE_TIE_REASON,
} from "../../../shared/constants/errorReasons";
import type { MemberRef, VoteInput } from "../../../shared/types/api";
import type { Block } from "../../../shared/types/content";
import {
  amendmentWindow,
  type AmendmentWindow,
  type Milestones,
} from "../../../shared/utils/calendar";
import type { OpError } from "../../../shared/utils/content/ops";
import type { VoteOutcome } from "../../../shared/utils/votes";
import {
  actsFor,
  canModerate,
  canReviewAmendments,
  requireActor,
  UNLINKED_ACCOUNT_MESSAGE,
  type Actor,
} from "./actor";
import { assemblySettings, loadMilestones } from "./documents";
import { assertAssemblyOpen } from "./documentRefusals";
import { loadAnswersOnValidation } from "./executiveMembers";
import { MEMBER_REF_COLUMNS } from "../members/dto";
import { documentAmendable, documentVoted } from "./documentGates";
import {
  resolveAmendment,
  resolveAssembly,
  resolveDocument,
} from "./resolvers";
import {
  MAIN_AUTHOR_MESSAGES,
  mainAuthorOf,
  type pickMainAuthor,
} from "./reviewState";
import {
  canSeeAmendment,
  canSeePositions,
  isDocumentPresenter,
  isDocumentProponent,
  type DocumentPresenters,
} from "./visibility";
import {
  insertedBlockIds,
  readMeta,
  unique,
  voteInputOutcome,
} from "./amendmentRules";

/**
 * Loading amendments and their document's context (part of amendments.ts,
 * MAN-11): findAmendments, the contexts handlers load, who sees an
 * amendment, and the guards every flow runs first.
 */

export type AssemblyRow = Awaited<ReturnType<typeof resolveAssembly>>;
type DocumentRow = Awaited<ReturnType<typeof resolveDocument>>;

/** The main author first, then the rest by acronym. */
export function orderAuthors(
  authors: MemberRef[],
  presentingMemberId?: string,
): MemberRef[] {
  return [...authors].sort((a, b) => {
    if (a.id === presentingMemberId) return -1;
    if (b.id === presentingMemberId) return 1;
    return a.acronym.localeCompare(b.acronym);
  });
}

// Loading ------------------------------------------------------------------

export function findAmendments(executor: Executor, where: SQL | undefined) {
  return executor.query.amendments.findMany({
    where,
    with: {
      authors: { with: { member: { columns: MEMBER_REF_COLUMNS } } },
      // The authors of what a transactional replaces are its insiders.
      sources: {
        columns: { sourceId: true },
        with: {
          source: {
            columns: { id: true },
            with: { authors: { columns: { memberId: true } } },
          },
        },
      },
      derived: { columns: { transactionalId: true } },
      acceptances: { with: { member: { columns: MEMBER_REF_COLUMNS } } },
      position: true,
    },
    orderBy: [
      asc(amendments.positionKey),
      asc(amendments.number),
      asc(amendments.createdAt),
    ],
  });
}

export type LoadedAmendment = Awaited<
  ReturnType<typeof findAmendments>
>[number];

/**
 * A loaded amendment without its text (`ops`, `meta`, `justification`):
 * what the control sheet reads of each one (findPresentedAmendments,
 * HOJ-3). A LoadedAmendment is one too.
 */
export type SheetLoadedAmendment = Omit<
  LoadedAmendment,
  "ops" | "meta" | "justification"
>;

/**
 * The original amendments behind these sources (user's decisions of
 * 2026-11-20): a source that is itself a transactional counts by what it
 * combines, down to the originals. Its parties are their main authors
 * (originalMainAuthors), and who may propose one is among their authors.
 */
export async function originalAmendments(
  documentId: string,
  sources: LoadedAmendment[],
): Promise<LoadedAmendment[]> {
  const result: LoadedAmendment[] = [];
  const seen = new Set<string>();
  let frontier = sources;
  while (frontier.length > 0) {
    const deeper: string[] = [];
    for (const source of frontier) {
      if (seen.has(source.id)) continue;
      seen.add(source.id);
      if (source.kind === "transactional" && source.sources.length > 0) {
        deeper.push(...source.sources.map((link) => link.sourceId));
      } else {
        result.push(source);
      }
    }
    const next = unique(deeper).filter((id) => !seen.has(id));
    frontier =
      next.length > 0
        ? await findAmendments(
            db,
            and(
              eq(amendments.documentId, documentId),
              inArray(amendments.id, next),
            ),
          )
        : [];
  }
  return result;
}

/**
 * The main authors who accept a transactional over these sources: those of
 * the original amendments, never who proposed a transactional it combines
 * (T13 over T12 over UEX1 asks UEX1's main author, not T12's).
 */
export async function originalMainAuthors(
  documentId: string,
  sources: LoadedAmendment[],
): Promise<(string | null)[]> {
  return (await originalAmendments(documentId, sources)).map(loadedMainAuthor);
}

/**
 * The parties of a transactional: the main authors of the amendments it
 * would replace (rows with the role "author"; rows with the role
 * "proponent" come from the earlier rule and are ignored).
 */
export function partiesOf(row: Pick<LoadedAmendment, "acceptances">) {
  return row.acceptances.filter((acceptance) => acceptance.role === "author");
}

/**
 * Members involved in a transactional besides its authors: its parties and
 * every author of the amendments it would replace. They see it while it is
 * private and read its correction notes.
 */
export function involvedMemberIds(
  row: Pick<LoadedAmendment, "acceptances" | "sources">,
): string[] {
  return unique([
    ...row.acceptances.map((acceptance) => acceptance.memberId),
    ...row.sources.flatMap((source) =>
      source.source.authors.map((author) => author.memberId),
    ),
  ]);
}

/** The main author of a loaded amendment (AmendmentDto.mainAuthorId). */
export function loadedMainAuthor(row: LoadedAmendment): string | null {
  return mainAuthorOf(
    row.authors.map((author) => author.memberId),
    readMeta(row).presentingMemberId,
  );
}

export async function loadAmendment(executor: Executor, id: string) {
  const [row] = await findAmendments(executor, eq(amendments.id, id));
  return row;
}

export interface DocumentAmendmentContext {
  actor: Actor;
  assembly: AssemblyRow;
  document: DocumentRow;
  settings: AssemblySettings;
  /** Effective amendment window; `late` is computed with `isLateSubmission`. */
  window: AmendmentWindow;
  /** The actor acts for the main presenter. */
  isProponent: boolean;
  /**
   * The actor acts for the main presenter or a co-presenter: either
   * answers the amendments (setAmendmentPosition).
   */
  isPresenter: boolean;
  positionsVisible: boolean;
  /** What an amendment the main presenter accepts becomes. */
  rule: AcceptedAmendmentRule;
  /**
   * The main presenter reads the amendments once validated, so it may
   * answer them before they are published (answersOnValidation).
   */
  presenterSeesValidated: boolean;
  now: Date;
}

export interface AmendmentContext extends DocumentAmendmentContext {
  amendment: LoadedAmendment;
  isAuthor: boolean;
}

/** The amendment context of a document the caller already resolved. */
export function buildDocumentAmendmentContext(
  actor: Actor,
  assembly: AssemblyRow,
  document: DocumentRow,
  milestones: Milestones,
  presenterSeesValidated: boolean,
  now = new Date(),
): DocumentAmendmentContext {
  const settings = assemblySettings(assembly);
  const isPresenter = isDocumentPresenter(actor, document);
  return {
    actor,
    assembly,
    document,
    settings,
    window: amendmentWindow(document, milestones),
    isProponent: isDocumentProponent(actor, document),
    isPresenter,
    positionsVisible: canSeePositions(actor, { document, isPresenter }),
    rule: document.acceptedAmendments,
    presenterSeesValidated,
    now,
  };
}

export async function loadAmendmentDocumentContext(
  event: H3Event,
): Promise<DocumentAmendmentContext> {
  const actor = await requireActor(event);
  const assembly = await resolveAssembly(
    actor,
    getRouterParam(event, "assembly"),
  );
  const document = await resolveDocument(
    actor,
    assembly.id,
    getRouterParam(event, "document"),
  );
  // Independent reads, at once (SRV-4).
  const [milestones, answersOnValidation] = await Promise.all([
    loadMilestones(db, assembly.id),
    loadAnswersOnValidation(db, document),
  ]);
  return buildDocumentAmendmentContext(
    actor,
    assembly,
    document,
    milestones,
    answersOnValidation,
  );
}

export function isAmendmentAuthor(actor: Actor, row: LoadedAmendment): boolean {
  return (
    row.createdByUserId === actor.user.id ||
    actsFor(
      actor,
      row.authors.map((author) => author.memberId),
    )
  );
}

/**
 * Correction notes are for the authors, the creator, the members involved in
 * a transactional, the Secretaría and the Mesa (AmendmentDto.correctionNote).
 */
export function canReadCorrection(actor: Actor, row: LoadedAmendment): boolean {
  return (
    canReviewAmendments(actor) ||
    canModerate(actor) ||
    isAmendmentAuthor(actor, row) ||
    actsFor(actor, involvedMemberIds(row))
  );
}

export function isVisible(
  ctx: DocumentAmendmentContext,
  row: LoadedAmendment,
): boolean {
  return canSeeLoadedAmendment(ctx.actor, row, ctx.document);
}

/** Loads the `[amendment]` route param. Hidden amendments answer 404. */
export async function loadAmendmentContext(
  event: H3Event,
): Promise<AmendmentContext> {
  const ctx = await loadAmendmentDocumentContext(event);
  const found = await resolveAmendment(
    ctx.document.id,
    getRouterParam(event, "amendment"),
  );
  const amendment = await loadAmendment(db, found.id);
  if (!amendment || !isVisible(ctx, amendment))
    fail(404, "Enmienda no encontrada");
  return {
    ...ctx,
    amendment,
    isAuthor: isAmendmentAuthor(ctx.actor, amendment),
  };
}

export async function loadBaseBlocks(document: DocumentRow): Promise<Block[]> {
  if (!document.baseVersionId) fail(409, "El documento no tiene texto base");
  const version = await db.query.documentVersions.findFirst({
    where: eq(documentVersions.id, document.baseVersionId),
    columns: { blocks: true },
  });
  if (!version) fail(409, "El documento no tiene texto base");
  return version.blocks;
}

export async function otherInsertedIds(
  tx: Tx,
  documentId: string,
  excludeId?: string,
): Promise<Set<string>> {
  const rows = await tx
    .select({ ops: amendments.ops })
    .from(amendments)
    .where(
      and(
        eq(amendments.documentId, documentId),
        excludeId ? ne(amendments.id, excludeId) : undefined,
      ),
    );
  return new Set(rows.flatMap((row) => insertedBlockIds(row.ops)));
}

// Guards ---------------------------------------------------------------------

/** The final vote fixes the text: nothing about its amendments changes afterwards. */
export function assertNotVoted(document: {
  finalVoteId: string | null;
  consolidatedVersionId: string | null;
}): void {
  if (documentVoted(document)) {
    fail(409, "El documento ya se ha votado", {
      reason: DOCUMENT_VOTED_REASON,
    });
  }
}

/** Early check on the loaded document; lockDocument re-checks it in the transaction. */
export function assertNotFinal(ctx: DocumentAmendmentContext): void {
  assertNotVoted(ctx.document);
}

/** Presenting or editing amendments needs a published, structured, amendable text. */
export function assertAmendable(ctx: DocumentAmendmentContext): void {
  if (!documentAmendable(ctx.document)) {
    fail(409, "El documento no admite enmiendas");
  }
  assertAssemblyOpen(ctx.assembly.status);
  assertNotFinal(ctx);
}

/** The main author picked for a draft or transactional, or a 422. */
export function mainAuthorOrFail(
  choice: ReturnType<typeof pickMainAuthor>,
): string | null {
  if (choice === "not_author" || choice === "required") {
    fail(422, MAIN_AUTHOR_MESSAGES[choice]);
  }
  return choice;
}

/**
 * Computes a vote (`voteInputOutcome`), under the vote's majority or else
 * `defaultMajority`. A tie under tieRule "repeat" answers 409 `vote_tie`
 * (VOTE_TIE_REASON) before anything is stored, and counts that exceed the
 * members present are refused.
 */
export function evaluateVoteInput(
  vote: VoteInput,
  settings: Pick<AssemblySettings, "denominator" | "tieRule">,
  defaultMajority: Majority = "simple",
): {
  majority: Majority;
  outcome: VoteOutcome & { result: "approved" | "rejected" };
} {
  const { majority, outcome } = voteInputOutcome(
    vote,
    settings,
    defaultMajority,
  );
  if (outcome.result === "tie") {
    fail(409, "Empate: hay que repetir la votación", {
      reason: VOTE_TIE_REASON,
    });
  }
  if (outcome.inconsistent) {
    fail(422, "Los votos emitidos superan a los miembros presentes", {
      reasons: [{ index: -1, reason: "inconsistent_counts" }],
    });
  }
  return {
    majority,
    outcome: outcome as VoteOutcome & { result: "approved" | "rejected" },
  };
}

export function assertValidOps(errors: OpError[]): void {
  if (errors.length > 0)
    fail(422, "La enmienda no es válida", { reasons: errors });
}

export async function assertMembers(
  ids: string[],
  activeOnly: boolean,
): Promise<void> {
  if (ids.length === 0) return;
  const rows = await db
    .select({ id: members.id, active: members.active })
    .from(members)
    .where(inArray(members.id, ids));
  if (
    rows.length !== ids.length ||
    (activeOnly && rows.some((row) => !row.active))
  ) {
    fail(422, "Algún miembro indicado no existe o no está activo");
  }
}

/**
 * Presenting member and authors of a draft. Moderators may present on behalf
 * of a member, which replaces their own member.
 */
export async function resolveDraftAuthors(
  actor: Actor,
  input: {
    onBehalfOfMemberId?: string | null;
    authorMemberIds?: string[];
    currentPresentingId?: string | null;
  },
): Promise<{ presentingMemberId: string; memberIds: string[] }> {
  const moderate = canModerate(actor);
  if (input.onBehalfOfMemberId && !moderate) {
    fail(403, "Solo la Mesa puede presentar enmiendas en nombre de un miembro");
  }
  const extra = input.authorMemberIds ?? [];
  const presentingMemberId =
    input.onBehalfOfMemberId ??
    input.currentPresentingId ??
    actor.memberId ??
    (moderate ? extra[0] : undefined);
  if (!presentingMemberId) {
    if (!moderate) fail(403, UNLINKED_ACCOUNT_MESSAGE);
    fail(422, "Indica el miembro que presenta la enmienda");
  }
  const memberIds = unique([presentingMemberId, ...extra]);
  await assertMembers(memberIds, true);
  return { presentingMemberId, memberIds };
}

/**
 * canSeeAmendment for a loaded row, with the presenters of its document
 * (they read it once validated, published or not).
 */
export function canSeeLoadedAmendment(
  actor: Actor,
  row: Pick<
    LoadedAmendment,
    | "kind"
    | "status"
    | "publishedAt"
    | "validatedAt"
    | "createdByUserId"
    | "authors"
    | "acceptances"
    | "sources"
  >,
  document: DocumentPresenters,
): boolean {
  return canSeeAmendment(actor, {
    kind: row.kind,
    status: row.status,
    publishedAt: row.publishedAt,
    validatedAt: row.validatedAt,
    documentPresenters: document,
    createdByUserId: row.createdByUserId,
    authorMemberIds: row.authors.map((author) => author.memberId),
    partyMemberIds: involvedMemberIds(row),
  });
}
