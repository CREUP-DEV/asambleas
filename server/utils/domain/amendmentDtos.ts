import { fail } from "../core/http";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "../../db";
import {
  amendmentRelations,
  amendments,
  transactionalRevisionAcceptances,
  transactionalRevisions,
  events,
  members,
  roles,
  users,
  votes,
} from "../../db/schema";
import {
  GENERIC_EXECUTIVE_MEMBER_ID,
  OPEN_REVISION_STATUSES,
} from "../../../shared/constants/domain";
import type {
  AcceptanceDto,
  AmendmentDto,
  DocumentAmendmentsDto,
  PartialDocumentAmendmentsDto,
  TransactionalRevisionDto,
  VoteDto,
} from "../../../shared/types/api";
import { changeKinds } from "../../../shared/utils/content/ops";
import {
  assemblyWritable,
  LOCKED_AMENDMENT_CAPABILITIES,
  lockWrites,
} from "../../../shared/utils/closedAssembly";
import { actsFor, canModerate, canReviewAmendments, type Actor } from "./actor";
import { loadPassageWordings, toPassageWordingDto } from "./wordings";
import { goneAmendmentIds, linkedAmendmentIds } from "./amendmentDependencies";
import { toVoteDto } from "./votes";
import { loadExecutiveMask, loadExecutiveMemberIds } from "./executiveMembers";
import { toMemberRef } from "../members/dto";
import { documentAmendable, documentVoted } from "./documentGates";
import type { unopenSourceReason } from "./reviewState";
import {
  amendmentReviewState,
  authorsApproval,
  positionRecordedBy,
  positionRecorder,
  proposingPresenterOf,
} from "./reviewState";
import {
  canSeeExecutiveMembers,
  redactAcceptances,
  redactAuthors,
  redactMembers,
  seesAnswerRecord,
  type ExecutiveMask,
} from "./visibility";
import {
  amendmentCapabilities,
  iso,
  readMeta,
  sourcesAreOpen,
  type StoredAmendmentMeta,
  toRelationDto,
  unique,
} from "./amendmentRules";
import {
  canReadCorrection,
  type DocumentAmendmentContext,
  findAmendments,
  isAmendmentAuthor,
  isVisible,
  loadAmendment,
  type LoadedAmendment,
  loadedMainAuthor,
  orderAuthors,
  partiesOf,
} from "./amendmentContext";

/**
 * AmendmentDto (part of amendments.ts, MAN-11): loading what the DTOs need,
 * projecting them for an actor, and the document's list.
 */

/**
 * AmendmentDto.proposer: the member that presented a transactional
 * (`meta.proposerMemberId`) and when, read among its authors and redacted
 * as they are (an executive office reads as "CEA" to whoever may not see
 * the offices). Null for any other amendment, for one the Mesa presented in
 * session, and when that member is no longer among its authors. Whether it
 * presents the document is decided here, on the real ids, before redacting
 * (proposingPresenterOf): two offices both read as "CEA".
 */
function proposerOf(
  actor: Actor,
  row: Pick<LoadedAmendment, "kind" | "authors" | "submittedAt">,
  meta: StoredAmendmentMeta,
  presenterIds: readonly (string | null)[],
): AmendmentDto["proposer"] {
  if (row.kind !== "transactional" || !meta.proposerMemberId) return null;
  const author = row.authors.find(
    (item) => item.memberId === meta.proposerMemberId,
  );
  if (!author) return null;
  const [member] = redactMembers(actor, [toMemberRef(author.member)]);
  if (!member) return null;
  const presentsDocument =
    proposingPresenterOf({
      kind: row.kind,
      proposerMemberId: meta.proposerMemberId,
      presenterIds,
    }) !== null;
  return { member, at: iso(row.submittedAt), presentsDocument };
}

// DTOs -----------------------------------------------------------------------

/**
 * What the DTOs of some amendments read from the database besides their
 * rows, the same whoever reads them: projectAmendmentDtos turns it into
 * one reader's DTOs without a query, so the live push of the amendments a
 * change touched (server/utils/live/amendmentsPush.ts) reads it once for
 * every stream of the room. Loaded for more rows than a reader gets, it
 * holds the same for the ones it does (everything is keyed by amendment,
 * vote, user or transactional).
 */
export interface AmendmentDtoData {
  voteById: Map<string, VoteDto>;
  sourceStates: Map<string, SourceState>;
  /** Without `mask`, which is the reader's (projectAmendmentDtos). */
  recorders: PositionRecorders;
  acceptanceRecorders: Map<string, string | null>;
  openRevisions: OpenRevisionRows;
  /**
   * The executive offices, read only when some row has an answer and
   * `executiveIds` asked for them; the mask of a reader who may not see
   * the offices (loadExecutiveMask).
   */
  executiveMemberIds: ReadonlySet<string> | null;
}

/**
 * Reads AmendmentDtoData for `rows`: `positions` reads who recorded each
 * answer (only a reader with `positionsVisible` gets them), and
 * `executiveIds` the offices a masked reader's answers hide.
 */
export async function loadAmendmentDtoData(
  rows: LoadedAmendment[],
  options: { positions: boolean; executiveIds: boolean },
): Promise<AmendmentDtoData> {
  const voteIds = unique(
    rows
      .map((row) => row.outcomeVoteId)
      .filter((id): id is string => Boolean(id)),
  );
  const answered = options.positions && rows.some((row) => row.position);
  // Independent reads, at once (SRV-4): each takes its own connection.
  const [
    voteRows,
    sourceStates,
    recorders,
    acceptanceRecorders,
    openRevisions,
    executiveMemberIds,
  ] = await Promise.all([
    voteIds.length > 0
      ? db.select().from(votes).where(inArray(votes.id, voteIds))
      : [],
    loadSourceStates(rows),
    loadPositionRecorders(options.positions ? rows : []),
    loadAcceptanceRecorders(rows),
    loadOpenRevisionRows(rows),
    answered && options.executiveIds ? loadExecutiveMemberIds(db) : null,
  ]);
  return {
    voteById: new Map(voteRows.map((row) => [row.id, toVoteDto(row)])),
    sourceStates,
    recorders,
    acceptanceRecorders,
    openRevisions,
    executiveMemberIds,
  };
}

export async function buildAmendmentDtos(
  ctx: DocumentAmendmentContext,
  rows: LoadedAmendment[],
  visibleIds?: Set<string>,
): Promise<AmendmentDto[]> {
  if (rows.length === 0) return [];
  const data = await loadAmendmentDtoData(rows, {
    positions: ctx.positionsVisible,
    executiveIds: !canSeeExecutiveMembers(ctx.actor),
  });
  return projectAmendmentDtos(ctx, rows, data, visibleIds);
}

/**
 * The DTOs of `rows` as the reader of `ctx` gets them, from what
 * loadAmendmentDtoData read (for these rows or more), without a query.
 * `visibleIds` are the amendments the reader sees that the DTOs may name
 * (their links, an open inclusion's additions); every one when absent.
 */
export function projectAmendmentDtos(
  ctx: DocumentAmendmentContext,
  rows: LoadedAmendment[],
  data: AmendmentDtoData,
  visibleIds?: Set<string>,
): AmendmentDto[] {
  const { voteById, sourceStates, acceptanceRecorders } = data;
  // The reader's mask only matters for an answer it reads.
  const answered = ctx.positionsVisible && rows.some((row) => row.position);
  let mask: ExecutiveMask = null;
  if (answered && !canSeeExecutiveMembers(ctx.actor)) {
    if (!data.executiveMemberIds) {
      throw new Error("Executive offices not loaded for a masked reader");
    }
    mask = data.executiveMemberIds;
  }
  const recorders: PositionRecorders = { ...data.recorders, mask };
  const moderate = canModerate(ctx.actor);
  const review = canReviewAmendments(ctx.actor);
  const voted = documentVoted(ctx.document);
  const amendable = documentAmendable(ctx.document);
  const writable = assemblyWritable(ctx.actor, ctx.assembly);
  const keep = (id: string) => !visibleIds || visibleIds.has(id);
  const openRevisions = projectOpenRevisions(ctx, data.openRevisions, keep);
  // From the stored rows: what the reader sees never hides an open one.
  const revising = new Set(
    data.openRevisions.revisions.map((revision) => revision.transactionalId),
  );

  return rows.map((row) => {
    const meta = readMeta(row);
    const approval = authorsApproval(row);
    const parties = partiesOf(row);
    const mainAuthor = loadedMainAuthor(row);
    // An executive area reads as "CEA" to whoever may not see the areas:
    // the authors, the main author's id and the parties of a transactional.
    const { authors, mainAuthorId } = redactAuthors(
      ctx.actor,
      row.authors.map((author) => toMemberRef(author.member)),
      mainAuthor,
    );
    return {
      id: row.id,
      documentId: row.documentId,
      number: row.number,
      code: row.code,
      kind: row.kind,
      status: row.status,
      admission: row.admission,
      late: row.late,
      ops: row.ops,
      globalReplace: meta.globalReplace ?? null,
      justification: row.justification,
      positionKey: row.positionKey,
      changeKinds: changeKinds(row.ops),
      authors: orderAuthors(authors, mainAuthorId ?? undefined),
      mainAuthorId,
      submittedAt: iso(row.submittedAt),
      validatedAt: iso(row.validatedAt),
      publishedAt: iso(row.publishedAt),
      reviewState: amendmentReviewState({
        ...row,
        authorsApproval: approval,
      }),
      correctionNote: canReadCorrection(ctx.actor, row)
        ? row.correctionNote
        : null,
      decidedAt: iso(row.decidedAt),
      approvalMethod: row.approvalMethod,
      outcomeNote: row.outcomeNote,
      outcomeVote: row.outcomeVoteId
        ? (voteById.get(row.outcomeVoteId) ?? null)
        : null,
      position:
        ctx.positionsVisible && row.position
          ? toPositionDto(
              row.position,
              row.id,
              ctx.document.proponentMemberId,
              recorders,
              seesAnswerRecord(ctx.actor, {
                insider: isAmendmentAuthor(ctx.actor, row),
                isPresenter: ctx.isPresenter,
              }),
            )
          : null,
      sourceIds: row.sources.map((source) => source.sourceId).filter(keep),
      transactionalIds: row.derived
        .map((derived) => derived.transactionalId)
        .filter(keep),
      acceptances: redactAcceptances(
        ctx.actor,
        parties.map((acceptance) => ({
          member: toMemberRef(acceptance.member),
          role: acceptance.role,
          decision: acceptance.decision,
          decidedAt: iso(acceptance.decidedAt),
          recordedBy: acceptanceRecordedBy(
            acceptanceRecorders.get(acceptanceKey(row.id, acceptance.memberId)),
          ),
        })),
      ),
      proposer: proposerOf(ctx.actor, row, meta, [
        ctx.document.proponentMemberId,
        ...ctx.document.coProponentMemberIds,
      ]),
      openRevision: openRevisions.get(row.id) ?? null,
      updatedAt: row.updatedAt.toISOString(),
      // A closed assembly is read-only but for an Admin (assemblyWritable):
      // every action on an amendment is locked, the Mesa's and the
      // Secretaría's too (`moderate`, `review`), but `edit`
      // (LOCKED_AMENDMENT_CAPABILITIES).
      can: lockWrites(
        amendmentCapabilities({
          status: row.status,
          admission: row.admission,
          approvalMethod: row.approvalMethod,
          isAuthor: isAmendmentAuthor(ctx.actor, row),
          isPresenter: ctx.isPresenter,
          moderate,
          review,
          actorMemberId: ctx.actor.memberId,
          acceptances: parties,
          validatedAt: row.validatedAt,
          publishedAt: row.publishedAt,
          authorsApproval: approval,
          rule: ctx.rule,
          presenterSeesValidated: ctx.presenterSeesValidated,
          sourcesOpen: transactionalSourcesOpen(row, sourceStates),
          voted,
          kind: row.kind,
          late: row.late,
          assemblyClosed: ctx.assembly.status === "closed",
          grouped: row.derived.length > 0,
          documentAmendable: amendable,
          // The real main author, never the redacted mainAuthorId.
          actsForMainAuthor: !!mainAuthor && actsFor(ctx.actor, [mainAuthor]),
          openRevision: revising.has(row.id),
        }),
        writable,
        LOCKED_AMENDMENT_CAPABILITIES,
      ),
    };
  });
}

/**
 * What PositionDto.recordedBy (positionRecordedBy) needs:
 * - `recordedAs`, by amendment id: `by` of the amendment's latest
 *   position_changed event, which says whether the Mesa recorded the
 *   answer, as it was then (every answer is recorded with one);
 * - `memberOf`, by user id: the member the user who recorded an answer acts
 *   for (null when none), compared with the document's current main
 *   presenter for answers with no such event;
 * - `roleOf`, by user id: the role of that user now, which tells the Mesa
 *   from the Secretaría and the Presidencia (positionRecorder).
 */
export interface PositionRecorders {
  recordedAs: Map<string, string | null>;
  memberOf: Map<string, string | null>;
  roleOf?: Map<string, string | null>;
  /**
   * By amendment id: the presenter the latest answer was given for (its
   * position_changed's memberId), main presenter or co-presenter.
   */
  answeredFor?: Map<string, string | null>;
  /** The executive offices the reader does not see (loadExecutiveMask). */
  mask?: ExecutiveMask;
}

/**
 * The main presenter's answer as a reader gets it (PositionDto): who gave
 * it and when only when `seesRecord` (seesAnswerRecord), the answer alone
 * otherwise.
 */
export function toPositionDto(
  position: NonNullable<LoadedAmendment["position"]>,
  amendmentId: string,
  mainPresenterId: string | null,
  recorders: PositionRecorders,
  seesRecord: boolean,
): PositionDto {
  const decidedBy = position.decidedByUserId;
  const recordedBy = positionRecordedBy({
    decidedByUserId: decidedBy,
    recordedAs: recorders.recordedAs.get(amendmentId),
    recorderMemberId: decidedBy ? recorders.memberOf.get(decidedBy) : null,
    mainPresenterId,
  });
  // A presenter's own answer names that presenter; an office the reader
  // does not see reads as the generic "CEA", as on the document.
  const answeredFor =
    recordedBy === "presenter"
      ? (recorders.answeredFor?.get(amendmentId) ?? mainPresenterId)
      : null;
  const answeredBy =
    answeredFor && recorders.mask?.has(answeredFor)
      ? GENERIC_EXECUTIVE_MEMBER_ID
      : answeredFor;
  return {
    position: position.position,
    comment: position.comment,
    recordedBy: seesRecord ? recordedBy : null,
    recorder: seesRecord
      ? positionRecorder(
          recordedBy,
          decidedBy ? recorders.roleOf?.get(decidedBy) : null,
        )
      : null,
    updatedAt: seesRecord ? position.updatedAt.toISOString() : null,
    answeredBy: seesRecord ? answeredBy : null,
  };
}

/**
 * What toPositionDto needs to say who gave each answer. With `actor`, the
 * offices it does not see are masked in `answeredBy`.
 */
export async function loadPositionRecorders(
  rows: readonly Pick<LoadedAmendment, "id" | "position">[],
  actor?: Actor,
): Promise<PositionRecorders> {
  const answered = rows.filter((row) => row.position);
  const recordedAs = new Map<string, string | null>();
  const answeredFor = new Map<string, string | null>();
  const userIds = unique(
    answered
      .map((row) => row.position?.decidedByUserId ?? null)
      .filter((id): id is string => id !== null),
  );
  // The events, the recorders and the mask depend only on `answered`: read
  // at once (SRV-4).
  const [latest, recorders, mask] = await Promise.all([
    answered.length > 0
      ? db
          .selectDistinctOn([events.entityId], {
            amendmentId: events.entityId,
            by: sql<string | null>`${events.payload}->>'by'`,
            memberId: sql<string | null>`${events.payload}->>'memberId'`,
          })
          .from(events)
          .where(
            and(
              eq(events.entityType, "amendment"),
              eq(events.type, "position_changed"),
              inArray(
                events.entityId,
                answered.map((row) => row.id),
              ),
            ),
          )
          .orderBy(events.entityId, desc(events.createdAt), desc(events.id))
      : [],
    userIds.length > 0
      ? db
          .select({
            id: users.id,
            memberId: users.memberId,
            role: roles.name,
          })
          .from(users)
          .leftJoin(roles, eq(roles.id, users.roleId))
          .where(inArray(users.id, userIds))
      : [],
    actor && answered.length > 0 ? loadExecutiveMask(db, actor) : null,
  ]);
  for (const row of latest) {
    recordedAs.set(row.amendmentId, row.by);
    answeredFor.set(row.amendmentId, row.memberId);
  }
  return {
    recordedAs,
    memberOf: new Map(recorders.map((row) => [row.id, row.memberId])),
    roleOf: new Map(recorders.map((row) => [row.id, row.role])),
    answeredFor,
    mask,
  };
}

/** Key of one party's answer to one transactional. */
function acceptanceKey(amendmentId: string, memberId: string): string {
  return `${amendmentId}:${memberId}`;
}

/**
 * AcceptanceDto.recordedBy, from the latest acceptance_recorded event of
 * that party: the Mesa recorded the answer when the event names the party
 * it answered for (`recordedForMemberId`), as it was then. An answer with no
 * such event (the creator's own, accepted when it presented it) is the
 * party's.
 */
export function acceptanceRecordedBy(
  recordedForMemberId: string | null | undefined,
): AcceptanceDto["recordedBy"] {
  return recordedForMemberId ? "mesa" : "party";
}

/**
 * What acceptanceRecordedBy needs, by acceptanceKey: `recordedForMemberId`
 * of the latest acceptance_recorded event of each party that answered a
 * transactional among `rows` (the Mesa can correct an answer, so only the
 * latest one counts).
 */
async function loadAcceptanceRecorders(
  rows: LoadedAmendment[],
): Promise<Map<string, string | null>> {
  const recordedFor = new Map<string, string | null>();
  const answered = rows.filter(
    (row) =>
      row.kind === "transactional" &&
      partiesOf(row).some((party) => party.decision !== "pending"),
  );
  if (answered.length === 0) return recordedFor;
  const partyOf = sql<string | null>`${events.payload}->>'memberId'`;
  const latest = await db
    .selectDistinctOn([events.entityId, partyOf], {
      amendmentId: events.entityId,
      memberId: partyOf,
      recordedFor: sql<
        string | null
      >`${events.payload}->>'recordedForMemberId'`,
    })
    .from(events)
    .where(
      and(
        eq(events.entityType, "amendment"),
        eq(events.type, "acceptance_recorded"),
        inArray(
          events.entityId,
          answered.map((row) => row.id),
        ),
      ),
    )
    .orderBy(events.entityId, partyOf, desc(events.createdAt), desc(events.id));
  for (const row of latest) {
    if (!row.memberId) continue;
    recordedFor.set(
      acceptanceKey(row.amendmentId, row.memberId),
      row.recordedFor,
    );
  }
  return recordedFor;
}

type SourceState = Parameters<typeof unopenSourceReason>[0] & { id: string };

/**
 * Where the amendments grouped by the submitted transactionals among `rows`
 * stand, by id: from `rows` when they are there (a document's list), read
 * otherwise.
 */
export async function loadSourceStates(
  rows: LoadedAmendment[],
): Promise<Map<string, SourceState>> {
  const known = new Map<string, SourceState>(rows.map((row) => [row.id, row]));
  const missing = unique(
    rows
      .filter(
        (row) => row.kind === "transactional" && row.status === "submitted",
      )
      .flatMap((row) => row.sources.map((source) => source.sourceId)),
  ).filter((id) => !known.has(id));
  if (missing.length > 0) {
    const extra = await db
      .select({
        id: amendments.id,
        status: amendments.status,
        admission: amendments.admission,
        validatedAt: amendments.validatedAt,
        decidedAt: amendments.decidedAt,
      })
      .from(amendments)
      .where(inArray(amendments.id, missing));
    for (const row of extra) known.set(row.id, row);
  }
  return known;
}

/** sourcesAreOpen for a loaded transactional; true for other kinds. */
export function transactionalSourcesOpen(
  row: Pick<LoadedAmendment, "kind" | "sources">,
  states: Map<string, SourceState>,
): boolean {
  if (row.kind !== "transactional") return true;
  const sources = row.sources.map((source) => states.get(source.sourceId));
  return (
    sources.every((source) => source !== undefined) &&
    sourcesAreOpen(sources.filter((source) => source !== undefined))
  );
}

/**
 * Reloads one amendment after a mutation and maps it for the actor. As in
 * the document's list, it names only the related amendments the actor can
 * see (sourceIds, transactionalIds): a source replaced by a transactional
 * the actor cannot see (one validated privately before validation always
 * published transactionals) does not point to it.
 */
export async function amendmentDto(
  ctx: DocumentAmendmentContext,
  id: string,
): Promise<AmendmentDto> {
  const row = await loadAmendment(db, id);
  if (!row) fail(404, "Enmienda no encontrada");
  const relatedIds = unique([
    ...row.sources.map((source) => source.sourceId),
    ...row.derived.map((derived) => derived.transactionalId),
  ]);
  const related =
    relatedIds.length > 0
      ? await findAmendments(db, inArray(amendments.id, relatedIds))
      : [];
  const visibleIds = new Set([
    row.id,
    ...related.filter((item) => isVisible(ctx, item)).map((item) => item.id),
  ]);
  const [dto] = await buildAmendmentDtos(ctx, [row], visibleIds);
  return dto!;
}

/**
 * amendmentDto for several amendments in one pass (a bulk outcome), by id:
 * each names only the related amendments the actor can see. One no longer
 * found is left out.
 */
export async function amendmentDtos(
  ctx: DocumentAmendmentContext,
  ids: string[],
): Promise<Map<string, AmendmentDto>> {
  if (ids.length === 0) return new Map();
  const rows = await findAmendments(db, inArray(amendments.id, ids));
  const relatedIds = unique(
    rows.flatMap((row) => [
      ...row.sources.map((source) => source.sourceId),
      ...row.derived.map((derived) => derived.transactionalId),
    ]),
  );
  const related =
    relatedIds.length > 0
      ? await findAmendments(db, inArray(amendments.id, relatedIds))
      : [];
  const visibleIds = new Set([
    ...rows.map((row) => row.id),
    ...related.filter((item) => isVisible(ctx, item)).map((item) => item.id),
  ]);
  const dtos = await buildAmendmentDtos(ctx, rows, visibleIds);
  return new Map(dtos.map((dto) => [dto.id, dto]));
}

// List ---------------------------------------------------------------------

export async function listDocumentAmendments(
  ctx: DocumentAmendmentContext,
): Promise<DocumentAmendmentsDto> {
  const rows = await findAmendments(
    db,
    eq(amendments.documentId, ctx.document.id),
  );
  const visible = rows.filter((row) => isVisible(ctx, row));
  const visibleIds = new Set(visible.map((row) => row.id));
  const ids = [...visibleIds];
  // The DTOs, the relations and the wordings need only the visible ids:
  // read at once (SRV-4).
  const [dtos, relationRows, wordingRows] = await Promise.all([
    buildAmendmentDtos(ctx, visible, visibleIds),
    ids.length > 0
      ? db
          .select()
          .from(amendmentRelations)
          .where(
            or(
              inArray(amendmentRelations.fromId, ids),
              inArray(amendmentRelations.toId, ids),
            ),
          )
          .orderBy(asc(amendmentRelations.createdAt))
      : [],
    loadPassageWordings(db, ctx.document.id),
  ]);

  return {
    amendments: dtos,
    relations: relationRows
      .filter((row) => visibleIds.has(row.fromId) && visibleIds.has(row.toId))
      .map(toRelationDto),
    wordings: wordingRows
      .filter((row) => row.amendmentIds.every((id) => visibleIds.has(id)))
      .map(toPassageWordingDto),
    baseVersionId: ctx.document.baseVersionId,
  };
}

/** findAmendments' order (text order), for rows read in more than one pass. */
function byTextOrder(a: LoadedAmendment, b: LoadedAmendment): number {
  if (a.positionKey !== b.positionKey) return a.positionKey - b.positionKey;
  if (a.number !== b.number) {
    // PostgreSQL puts nulls last in ascending order.
    if (a.number === null) return 1;
    if (b.number === null) return -1;
    return a.number - b.number;
  }
  return a.createdAt.getTime() - b.createdAt.getTime();
}

/**
 * Some amendments of the document (GET .../amendments?ids=), each DTO the
 * one listDocumentAmendments would send, for a reader that already holds the
 * list and only needs what a live event changed (docs/api.md). Besides the
 * asked ones it sends those whose DTO reads them (linkedAmendmentIds: the
 * amendments a transactional groups, the transactionals over one), and it
 * keeps a linked id in a DTO only when the reader sees it, as the list does:
 * what the DTOs name (their sources and transactionals, the amendments an
 * open inclusion would add) is read for that. Only from the asked ones the
 * reader sees: one hidden from it names nothing it is linked to. `gone` are
 * the asked ones it does not get. Relations and wordings are left out.
 */
export async function listDocumentAmendmentsByIds(
  ctx: DocumentAmendmentContext,
  ids: string[],
): Promise<PartialDocumentAmendmentsDto> {
  const data = await loadAmendmentsByIds(ctx.document.id, ids, {
    positions: ctx.positionsVisible,
    executiveIds: !canSeeExecutiveMembers(ctx.actor),
  });
  return projectAmendmentsByIds(ctx, data, ids);
}

/**
 * What listDocumentAmendmentsByIds reads of the database for some ids of a
 * document, the same for every reader: the asked amendments, every one
 * they link to, every one those and an open inclusion over them name, and
 * what their DTOs read (AmendmentDtoData). A reader sees only some of
 * them; projectAmendmentsByIds picks those without a query, so the live
 * push reads this once for the whole room (amendmentsPush.ts).
 */
export interface AmendmentsByIdsData {
  /** The asked amendments of the document, in text order. */
  asked: LoadedAmendment[];
  /** The ones they link to (linkedAmendmentIds), in text order. */
  linked: LoadedAmendment[];
  /** Every amendment read, asked, linked or named, by id. */
  byId: Map<string, LoadedAmendment>;
  /** The additions of each open revision, by transactional id. */
  addedSourceIds: Map<string, string[]>;
  /** For the asked and the linked ones. */
  dto: AmendmentDtoData;
}

export async function loadAmendmentsByIds(
  documentId: string,
  ids: string[],
  options: { positions: boolean; executiveIds: boolean },
): Promise<AmendmentsByIdsData> {
  const byId = new Map<string, LoadedAmendment>();
  const inDocument = async (list: string[]) => {
    const missing = list.filter((id) => !byId.has(id));
    const rows =
      missing.length > 0
        ? await findAmendments(
            db,
            and(
              eq(amendments.documentId, documentId),
              inArray(amendments.id, missing),
            ),
          )
        : [];
    for (const row of rows) byId.set(row.id, row);
    return rows;
  };
  // Every reader's asked ones link to some of these: linkedAmendmentIds of
  // a part of the rows is within those of all of them and the rows.
  const asked = await inDocument(ids);
  const linked = await inDocument(linkedAmendmentIds(asked));
  const pool = [...asked, ...linked];
  const openTransactionalIds = pool
    .filter((row) => row.kind === "transactional" && row.status === "submitted")
    .map((row) => row.id);
  const revisions =
    openTransactionalIds.length > 0
      ? await db
          .select({
            transactionalId: transactionalRevisions.transactionalId,
            addedSourceIds: transactionalRevisions.addedSourceIds,
          })
          .from(transactionalRevisions)
          .where(
            and(
              inArray(
                transactionalRevisions.transactionalId,
                openTransactionalIds,
              ),
              inArray(transactionalRevisions.status, [
                ...OPEN_REVISION_STATUSES,
              ]),
            ),
          )
      : [];
  const addedSourceIds = new Map<string, string[]>();
  for (const revision of revisions) {
    addedSourceIds.set(revision.transactionalId, [
      ...(addedSourceIds.get(revision.transactionalId) ?? []),
      ...revision.addedSourceIds,
    ]);
  }
  await inDocument(
    linkedAmendmentIds(
      pool,
      revisions.flatMap((revision) => revision.addedSourceIds),
    ),
  );
  return {
    asked,
    linked,
    byId,
    addedSourceIds,
    dto: await loadAmendmentDtoData(pool, options),
  };
}

/**
 * listDocumentAmendmentsByIds' answer for the reader of `ctx`, from what
 * loadAmendmentsByIds read for these ids (or more), without a query.
 */
export function projectAmendmentsByIds(
  ctx: DocumentAmendmentContext,
  data: AmendmentsByIdsData,
  ids: string[],
): PartialDocumentAmendmentsDto {
  const wanted = new Set(ids);
  // Only from what the reader sees: an amendment hidden from it tells it
  // nothing, not even what it is linked to.
  const asked = data.asked.filter(
    (row) => wanted.has(row.id) && isVisible(ctx, row),
  );
  const links = new Set(linkedAmendmentIds(asked));
  const added = data.linked.filter(
    (row) => links.has(row.id) && isVisible(ctx, row),
  );
  const visible = [...asked, ...added].sort(byTextOrder);

  // What the DTOs name, kept only when the reader sees it (`keep` in
  // projectAmendmentDtos): their links and an open inclusion's additions.
  const additions = visible
    .filter((row) => row.kind === "transactional" && row.status === "submitted")
    .flatMap((row) => data.addedSourceIds.get(row.id) ?? []);
  const named = linkedAmendmentIds(visible, additions)
    .map((id) => data.byId.get(id))
    .filter((row): row is LoadedAmendment => row !== undefined);

  const visibleIds = new Set(
    [...visible, ...named.filter((row) => isVisible(ctx, row))].map(
      (row) => row.id,
    ),
  );
  const dtos = projectAmendmentDtos(ctx, visible, data.dto, visibleIds);
  return {
    amendments: dtos,
    gone: goneAmendmentIds(
      ids,
      dtos.map((dto) => dto.id),
    ),
    baseVersionId: ctx.document.baseVersionId,
  };
}

/**
 * The open inclusion of each of these transactionals, as the reader gets
 * it (TransactionalRevisionDto): its parents only when the reader sees
 * them, its parties with offices redacted.
 */
/**
 * The open revisions (inclusions) of the submitted transactionals among
 * `rows`, with their parties, as stored: projectOpenRevisions makes each
 * reader's TransactionalRevisionDto of them.
 */
interface OpenRevisionRows {
  revisions: (typeof transactionalRevisions.$inferSelect)[];
  parties: Awaited<ReturnType<typeof selectRevisionParties>>;
}

async function loadOpenRevisionRows(
  rows: LoadedAmendment[],
): Promise<OpenRevisionRows> {
  const ids = rows
    .filter((row) => row.kind === "transactional" && row.status === "submitted")
    .map((row) => row.id);
  if (ids.length === 0) return { revisions: [], parties: [] };
  const revisions = await db
    .select()
    .from(transactionalRevisions)
    .where(
      and(
        inArray(transactionalRevisions.transactionalId, ids),
        inArray(transactionalRevisions.status, [...OPEN_REVISION_STATUSES]),
      ),
    );
  if (revisions.length === 0) return { revisions, parties: [] };
  return {
    revisions,
    parties: await selectRevisionParties(
      revisions.map((revision) => revision.id),
    ),
  };
}

function selectRevisionParties(revisionIds: string[]) {
  return db
    .select({
      revisionId: transactionalRevisionAcceptances.revisionId,
      decision: transactionalRevisionAcceptances.decision,
      decidedAt: transactionalRevisionAcceptances.decidedAt,
      member: {
        id: members.id,
        acronym: members.acronym,
        name: members.name,
        kind: members.kind,
      },
    })
    .from(transactionalRevisionAcceptances)
    .innerJoin(
      members,
      eq(members.id, transactionalRevisionAcceptances.memberId),
    )
    .where(inArray(transactionalRevisionAcceptances.revisionId, revisionIds))
    .orderBy(asc(members.acronym));
}

/**
 * The open revision of each submitted transactional, by its id, as the
 * reader of `ctx` gets it: the additions it sees (`keep`), the parties'
 * answers redacted for it and what it may do.
 */
function projectOpenRevisions(
  ctx: DocumentAmendmentContext,
  { revisions, parties }: OpenRevisionRows,
  keep: (id: string) => boolean,
): Map<string, TransactionalRevisionDto> {
  const result = new Map<string, TransactionalRevisionDto>();
  const moderate = canModerate(ctx.actor);
  const review = canReviewAmendments(ctx.actor);
  const writable = assemblyWritable(ctx.actor, ctx.assembly);
  for (const revision of revisions) {
    const own = parties.filter((party) => party.revisionId === revision.id);
    const pendingFor = (memberId: string | null) =>
      own.some(
        (party) => party.member.id === memberId && party.decision === "pending",
      );
    result.set(revision.transactionalId, {
      id: revision.id,
      status: revision.status as TransactionalRevisionDto["status"],
      addedSourceIds: revision.addedSourceIds.filter(keep),
      ops: revision.ops,
      justification: revision.justification,
      staffProposed: revision.staffProposed,
      createdAt: revision.createdAt.toISOString(),
      acceptances: redactAcceptances(
        ctx.actor,
        own.map((party) => ({
          member: toMemberRef(party.member),
          role: "author" as const,
          decision: party.decision,
          decidedAt: iso(party.decidedAt),
          recordedBy: "party" as const,
        })),
      ),
      // Locked with the rest once the assembly is closed (assemblyWritable).
      can: lockWrites(
        {
          answer:
            revision.status === "pending_parties" &&
            (moderate || pendingFor(ctx.actor.memberId)),
          validate: revision.status === "pending_validation" && review,
          cancel:
            revision.proposedByUserId === ctx.actor.user.id ||
            moderate ||
            review,
        },
        writable,
        ["answer", "validate", "cancel"],
      ),
    });
  }
  return result;
}
