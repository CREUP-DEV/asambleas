import { createError } from "h3";
import { fail } from "../core/http";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { db } from "../../db";
import {
  agendaItems,
  amendmentAcceptances,
  amendmentAuthors,
  amendments,
  assemblies,
  documentVersions,
  documents,
} from "../../db/schema";
import type { DocumentStatus } from "~~/shared/constants/domain";
import type { AmendmentOp, Block } from "~~/shared/types/content";
import type {
  MeWorkAcceptanceDto,
  MeWorkAmendmentDto,
  MeWorkAssemblyRef,
  MeWorkDocumentDto,
  MeWorkDto,
  MeWorkProponentDto,
  MeWorkReviewDto,
  ReviewQueueAmendmentDto,
  ReviewQueueDto,
  ReviewValidatedDto,
} from "~~/shared/types/api";
import { amendmentWindow, deadlineCutoff } from "~~/shared/utils/calendar";
import { usesReviewQueue } from "~~/shared/utils/permissionRules";
import {
  type BlockLabel,
  blockLabels,
  blockLabelsByKind,
  firstChangeLabel,
} from "~~/shared/utils/content/locations";
import { canManageDocuments, canReviewAmendments, type Actor } from "./actor";
import { countPendingFormCorrections } from "./formCorrections";
import {
  buildAmendmentDtos,
  buildDocumentAmendmentContext,
  canSeeLoadedAmendment,
  findAmendmentsAwaitingReview,
  findSubmittedAmendments,
  findTransactionalsAwaitingMember,
  findValidatedPublishedAmendments,
  loadedMainAuthor,
  membersSourcesOf,
} from "./amendments";
import { loadAgendaItems, visibleDocumentsCondition } from "./assemblies";
import { loadExecutiveMemberIds } from "./executiveMembers";
import { loadWorkSigning } from "./workSigning";
import { assemblyRef } from "./workRefs";
import {
  buildDocumentSummaries,
  loadMilestones,
  loadMilestonesByAssembly,
} from "./documents";
import {
  coPresentedBy,
  loadCoProponentIds,
  withCoPresenterIds,
} from "./presenters";
import {
  SETTLED_PRIVATE_STATUSES,
  agendaPositions,
  amendmentReviewState,
  authorsApproval,
  countPositionsPending,
  hasPendingReview,
  type ReviewCounts,
} from "./reviewState";
import {
  canSeeAssembly,
  canSeeDocument,
  redactMemberOrNull,
} from "./visibility";
import {
  SHELVED_DOCUMENT_STATUSES,
  acceptsAmendmentDrafts,
  isShelvedDocument,
  workDocumentClosedAt,
} from "./workFilters";

/**
 * The Secretaría's validation inbox (GET .../review) and each user's work on
 * the home page (GET /api/me/work). docs/api.md, "Review and work".
 */

type AssemblyRow = typeof assemblies.$inferSelect;

/** Statuses a presenter still works on or follows: not withdrawn nor postponed. */
const WORK_DOCUMENT_STATUSES: DocumentStatus[] = [
  "draft",
  "submitted",
  "published",
];

/** Amendments past these statuses are decided and leave the home page. */
const OPEN_AMENDMENT_STATUSES = ["draft", "submitted"] as const;

export function canUseReviewQueue(actor: Actor): boolean {
  return usesReviewQueue(actor.can);
}

/** GET .../review: 403 for whoever does not use the inbox (canUseReviewQueue). */
export function requireReviewQueue(actor: Actor): void {
  if (!canUseReviewQueue(actor)) {
    fail(403, "No tienes permiso para revisar la documentación");
  }
}

/**
 * MeWorkProponentDto.answerBy: the main presenter is expected to answer
 * every amendment before the assembly starts. Nothing once it is in session.
 */
function proponentAnswerBy(assembly: AssemblyRow): string | null {
  return assembly.status === "in_session"
    ? null
    : assembly.startDate.toISOString();
}

// Validation inbox ---------------------------------------------------------------

/**
 * What waits for the Secretaría in one assembly (document:manage or
 * amendment:review): presented documents to validate, for document:manage,
 * and, for amendment:review, amendments to validate or publish, late ones
 * waiting for the assembly's decision and, read only, member-proposed
 * transactionals waiting for their main authors
 * (findAmendmentsAwaitingReview), grouped by document in agenda order (then
 * creation order) and then in text order. Amendments of withdrawn or
 * postponed documents are left out (isShelvedDocument).
 */
export async function loadReviewQueue(
  actor: Actor,
  assembly: AssemblyRow,
): Promise<ReviewQueueDto> {
  const manageDocuments = canManageDocuments(actor);
  const reviewAmendments = canReviewAmendments(actor);
  if (!manageDocuments && !reviewAmendments) {
    throw createError({
      statusCode: 403,
      message: "No tienes permiso para revisar la documentación",
    });
  }

  const { visible, milestones } = await loadReviewDocuments(actor, assembly);
  const now = new Date();

  const documentDtos = manageDocuments
    ? await buildDocumentSummaries(
        db,
        actor,
        visible.filter((row) => row.status === "submitted"),
        new Map([[assembly.id, milestones]]),
        now,
      )
    : [];

  // A withdrawn or postponed document's amendments wait for nobody until it
  // is published again (isShelvedDocument; loadWorkReview counts the same).
  const amendmentDtos = reviewAmendments
    ? await buildReviewAmendments(
        actor,
        assembly,
        visible,
        milestones,
        await findAmendmentsAwaitingReview(
          visible.filter((row) => !isShelvedDocument(row)),
        ),
        now,
      )
    : [];

  // Corrections of form a presenter proposed, for the Secretaría.
  const pendingCorrections = manageDocuments
    ? await countPendingFormCorrections(
        db,
        visible.map((row) => row.id),
      )
    : new Map<string, number>();
  const formCorrections = visible
    .filter((row) => (pendingCorrections.get(row.id) ?? 0) > 0)
    .map((row) => ({
      document: { id: row.id, slug: row.slug, title: row.title },
      count: pendingCorrections.get(row.id) ?? 0,
    }));

  return {
    documents: documentDtos,
    amendments: amendmentDtos,
    formCorrections,
  };
}

type ReviewDocumentRow = Awaited<
  ReturnType<typeof loadReviewDocuments>
>["visible"][number];

/**
 * The documents of the assembly the actor can see, in the order the
 * assembly will debate them (agenda order, then creation order), with the
 * assembly's calendar.
 */
async function loadReviewDocuments(actor: Actor, assembly: AssemblyRow) {
  const [rows, milestones, items] = await Promise.all([
    db.query.documents
      .findMany({
        where: eq(documents.assemblyId, assembly.id),
        with: { proponent: true },
        orderBy: (table, { asc: ascending }) => [
          ascending(table.createdAt),
          ascending(table.id),
        ],
      })
      .then((list) => withCoPresenterIds(db, list)),
    loadMilestones(db, assembly.id),
    loadAgendaItems(db, assembly.id),
  ]);
  // The Secretaría reviews in the order the assembly will debate.
  const position = agendaPositions(items);
  const visible = rows
    .filter((row) => canSeeDocument(actor, row))
    .sort(
      (a, b) =>
        (position.get(a.agendaItemId) ?? Number.MAX_SAFE_INTEGER) -
        (position.get(b.agendaItemId) ?? Number.MAX_SAFE_INTEGER),
    );
  return { visible, milestones };
}

/** The amendments found, as DTOs with their document, document by document. */
async function buildReviewAmendments(
  actor: Actor,
  assembly: AssemblyRow,
  visible: ReviewDocumentRow[],
  milestones: Awaited<ReturnType<typeof loadMilestones>>,
  found: Awaited<ReturnType<typeof findAmendmentsAwaitingReview>>,
  now: Date,
): Promise<ReviewQueueAmendmentDto[]> {
  const result: ReviewQueueAmendmentDto[] = [];
  if (found.length === 0) return result;
  const executiveIds = await loadExecutiveMemberIds(db);
  for (const document of visible) {
    const own = found.filter((row) => row.documentId === document.id);
    if (own.length === 0) continue;
    const ctx = buildDocumentAmendmentContext(
      actor,
      assembly,
      document,
      milestones,
      document.proponentMemberId !== null &&
        executiveIds.has(document.proponentMemberId),
      now,
    );
    const ref = {
      id: document.id,
      slug: document.slug,
      title: document.title,
      reference: document.reference,
    };
    for (const amendment of await buildAmendmentDtos(ctx, own)) {
      result.push({ document: ref, amendment });
    }
  }
  return result;
}

/**
 * «Publicadas» in the validation inbox (GET .../review/validated, amendment:
 * review; user's decision of 2026-11-20): the amendments it validated and
 * published that are still undecided and whose validation can still be
 * taken back (`can.unvalidate`), by document in agenda order and then in
 * text order. Read only when the tab is opened, so the inbox stays light.
 */
export async function loadValidatedAmendments(
  actor: Actor,
  assembly: AssemblyRow,
): Promise<ReviewValidatedDto> {
  if (!canReviewAmendments(actor)) {
    throw createError({
      statusCode: 403,
      message: "No tienes permiso para revisar enmiendas",
    });
  }
  const { visible, milestones } = await loadReviewDocuments(actor, assembly);
  const rows = await buildReviewAmendments(
    actor,
    assembly,
    visible,
    milestones,
    await findValidatedPublishedAmendments(visible),
    new Date(),
  );
  return {
    amendments: rows.filter((row) => row.amendment.can.unvalidate),
  };
}

// Home page -----------------------------------------------------------------------

/**
 * Assemblies that are not closed and that the actor can see, soonest
 * first: the home page's and the notices' (GET /api/me/notices).
 */
export async function loadWorkAssemblies(actor: Actor): Promise<AssemblyRow[]> {
  const rows = await db
    .select()
    .from(assemblies)
    .where(ne(assemblies.status, "closed"))
    .orderBy(asc(assemblies.startDate), asc(assemblies.id));
  return rows.filter((row) => canSeeAssembly(actor, row));
}

/** Rows sorted by the order of their assembly in `assemblyRows`. */
function byAssemblyOrder<T extends { assembly: MeWorkAssemblyRef }>(
  rows: T[],
  assemblyRows: AssemblyRow[],
): T[] {
  const order = assemblyRows.map((row) => row.id);
  return rows.sort(
    (a, b) => order.indexOf(a.assembly.id) - order.indexOf(b.assembly.id),
  );
}

/**
 * Documents the actor's member presents, as main presenter or co-presenter,
 * with where each one stands. A draft whose presentation is closed for the
 * actor (isWorkDocumentOpen) is no task, since the server would refuse to
 * submit it: it carries the deadline that passed (`presentationClosedAt`,
 * workDocumentClosedAt) and the home page names it in a quiet line.
 */
async function loadWorkDocuments(
  actor: Actor,
  assemblyRows: AssemblyRow[],
  now: Date,
): Promise<MeWorkDocumentDto[]> {
  if (!actor.memberId || assemblyRows.length === 0) return [];
  const byId = new Map(assemblyRows.map((row) => [row.id, row]));
  const rows = await db.query.documents.findMany({
    where: and(
      inArray(documents.assemblyId, [...byId.keys()]),
      or(
        eq(documents.proponentMemberId, actor.memberId),
        coPresentedBy(actor.memberId),
      ),
      inArray(documents.status, WORK_DOCUMENT_STATUSES),
    ),
    with: { proponent: true },
    orderBy: (table, { asc: ascending }) => [
      ascending(table.createdAt),
      ascending(table.id),
    ],
  });
  const seen = (await withCoPresenterIds(db, rows)).filter((row) =>
    canSeeDocument(actor, row),
  );
  const milestones = await loadMilestonesByAssembly(db, [...byId.keys()]);
  const manager = canManageDocuments(actor);
  const draftItemIds = manager
    ? []
    : [
        ...new Set(
          seen
            .filter((row) => row.status === "draft")
            .map((row) => row.agendaItemId),
        ),
      ];
  const items = new Map(
    (draftItemIds.length > 0
      ? await db
          .select({
            id: agendaItems.id,
            acceptsSubmissions: agendaItems.acceptsSubmissions,
            generatedForDocumentId: agendaItems.generatedForDocumentId,
          })
          .from(agendaItems)
          .where(inArray(agendaItems.id, draftItemIds))
      : []
    ).map((item) => [item.id, item]),
  );
  const summaries = await buildDocumentSummaries(
    db,
    actor,
    seen,
    milestones,
    now,
  );
  return byAssemblyOrder(
    seen.map((row, index) => {
      const closedAt = workDocumentClosedAt(
        row,
        items.get(row.agendaItemId),
        milestones.get(row.assemblyId) ?? {},
        manager,
        now,
      );
      return {
        assembly: assemblyRef(byId.get(row.assemblyId)!),
        document: summaries[index]!,
        ...(closedAt ? { presentationClosedAt: closedAt.toISOString() } : {}),
      };
    }),
    assemblyRows,
  );
}

/**
 * Amendments the actor's member wrote that are not decided yet, newest
 * change first. A draft whose document no longer takes amendments (voted,
 * withdrawn, postponed: acceptsAmendmentDrafts) is left out, since it can no
 * longer be edited or presented.
 */
async function loadWorkAmendments(
  actor: Actor,
  assemblyRows: AssemblyRow[],
): Promise<MeWorkAmendmentDto[]> {
  if (!actor.memberId || assemblyRows.length === 0) return [];
  const byId = new Map(assemblyRows.map((row) => [row.id, row]));
  const rows = await db
    .select({
      id: amendments.id,
      kind: amendments.kind,
      code: amendments.code,
      status: amendments.status,
      late: amendments.late,
      admission: amendments.admission,
      validatedAt: amendments.validatedAt,
      publishedAt: amendments.publishedAt,
      correctionNote: amendments.correctionNote,
      correctionRequestedAt: amendments.correctionRequestedAt,
      updatedAt: amendments.updatedAt,
      documentId: documents.id,
      documentSlug: documents.slug,
      documentTitle: documents.title,
      documentStatus: documents.status,
      documentFormat: documents.format,
      documentAmendable: documents.amendable,
      baseVersionId: documents.baseVersionId,
      finalVoteId: documents.finalVoteId,
      consolidatedVersionId: documents.consolidatedVersionId,
      proponentMemberId: documents.proponentMemberId,
      submittedByUserId: documents.submittedByUserId,
      assemblyId: documents.assemblyId,
      amendmentsOpenAt: documents.amendmentsOpenAt,
      amendmentsCloseAt: documents.amendmentsCloseAt,
      // Only a draft's changes, for where it acts (UXM-11): no other
      // amendment's travel.
      draftOps: sql<
        AmendmentOp[] | null
      >`case when ${amendments.status} = 'draft' then ${amendments.ops} end`,
    })
    .from(amendments)
    .innerJoin(
      amendmentAuthors,
      eq(amendmentAuthors.amendmentId, amendments.id),
    )
    .innerJoin(documents, eq(documents.id, amendments.documentId))
    .where(
      and(
        eq(amendmentAuthors.memberId, actor.memberId),
        inArray(amendments.status, [...OPEN_AMENDMENT_STATUSES]),
        inArray(documents.assemblyId, [...byId.keys()]),
      ),
    )
    .orderBy(desc(amendments.updatedAt), asc(amendments.id))
    .then((list) =>
      list.filter(
        (row) =>
          row.status !== "draft" ||
          acceptsAmendmentDrafts({
            status: row.documentStatus,
            format: row.documentFormat,
            amendable: row.documentAmendable,
            baseVersionId: row.baseVersionId,
            finalVoteId: row.finalVoteId,
            consolidatedVersionId: row.consolidatedVersionId,
          }),
      ),
    );

  // A transactional waits for its main authors before the Secretaría.
  const transactionalIds = rows
    .filter((row) => row.kind === "transactional")
    .map((row) => row.id);
  // The base text of each document with a draft, read once, for where its
  // drafts act (UXM-11); no read when there are none.
  const draftBaseIds = [
    ...new Set(
      rows
        .filter((row) => row.draftOps !== null && row.baseVersionId !== null)
        .map((row) => row.baseVersionId!),
    ),
  ];
  const [acceptanceRows, coProponents, baseRows] = await Promise.all([
    transactionalIds.length > 0
      ? db
          .select({
            amendmentId: amendmentAcceptances.amendmentId,
            role: amendmentAcceptances.role,
            decision: amendmentAcceptances.decision,
          })
          .from(amendmentAcceptances)
          .where(inArray(amendmentAcceptances.amendmentId, transactionalIds))
      : Promise.resolve([]),
    loadCoProponentIds(db, [...new Set(rows.map((row) => row.documentId))]),
    draftBaseIds.length > 0
      ? db
          .select({ id: documentVersions.id, blocks: documentVersions.blocks })
          .from(documentVersions)
          .where(inArray(documentVersions.id, draftBaseIds))
      : Promise.resolve([]),
  ]);
  const whereOf = draftWhere(baseRows, (assemblyId) =>
    blockLabelsByKind(byId.get(assemblyId)?.endDate),
  );
  // The close of the amendment window of a plain draft (UXM-11).
  const milestones = await loadMilestonesByAssembly(db, [
    ...new Set(
      rows
        .filter((row) => showsAmendmentWindow(row))
        .map((row) => row.assemblyId),
    ),
  ]);
  const closesAtOf = (row: (typeof rows)[number]): Date | null =>
    showsAmendmentWindow(row)
      ? amendmentWindow(row, milestones.get(row.assemblyId) ?? {}).closesAt
      : null;

  return rows
    .filter((row) =>
      canSeeDocument(actor, {
        status: row.documentStatus,
        proponentMemberId: row.proponentMemberId,
        coProponentMemberIds: coProponents.get(row.documentId) ?? [],
        submittedByUserId: row.submittedByUserId,
      }),
    )
    .map((row) => ({
      assembly: assemblyRef(byId.get(row.assemblyId)!),
      document: {
        id: row.documentId,
        slug: row.documentSlug,
        title: row.documentTitle,
      },
      amendment: {
        id: row.id,
        code: row.code,
        status: row.status,
        reviewState: amendmentReviewState({
          ...row,
          authorsApproval: authorsApproval({
            kind: row.kind,
            acceptances: acceptanceRows.filter(
              (acceptance) => acceptance.amendmentId === row.id,
            ),
          }),
        }),
        // The actor's member wrote it: the note is for them.
        correctionNote: row.correctionNote,
        late: row.late,
        admission: row.admission,
        updatedAt: row.updatedAt.toISOString(),
        ...withClosesAt(closesAtOf(row)),
        ...withWhere(whereOf(row)),
      },
    }));
}

/**
 * Where each of the member's drafts acts (MeWorkAmendmentDto.where,
 * UXM-11), as «Mías» places it (firstChangeLabel): the label of the first
 * block it changes in its document's base text (`bases`, the base texts of
 * the documents with drafts), labelled by kind as its assembly does
 * (`byKind`, blockLabelsByKind). Each text's labels are built once,
 * whatever its number of drafts. Null for anything but a draft, and when
 * nothing places it.
 */
export function draftWhere(
  bases: readonly { id: string; blocks: Block[] }[],
  byKind: (assemblyId: string) => boolean,
): (row: {
  draftOps: AmendmentOp[] | null;
  baseVersionId: string | null;
  assemblyId: string;
}) => BlockLabel | null {
  const blocksById = new Map(bases.map((base) => [base.id, base.blocks]));
  const labelsById = new Map<string, Map<string, BlockLabel>>();
  return (row) => {
    if (row.draftOps === null || row.baseVersionId === null) return null;
    const blocks = blocksById.get(row.baseVersionId);
    if (!blocks) return null;
    let labels = labelsById.get(row.baseVersionId);
    if (!labels) {
      labels = blockLabels(blocks, { byKind: byKind(row.assemblyId) });
      labelsById.set(row.baseVersionId, labels);
    }
    return firstChangeLabel(row.draftOps, blocks, labels);
  };
}

function withWhere(where: BlockLabel | null): { where?: BlockLabel } {
  return where ? { where } : {};
}

/**
 * Whether a work-list amendment carries the close of its document's amendment
 * window (UXM-11), as its presentation reads it (amendmentWindow): only a
 * plain draft. A correction is exempt, and a transactional is never judged
 * late (submitAmendment presents it with `late: false`).
 */
export function showsAmendmentWindow(row: {
  status: string;
  kind: string;
  correctionRequestedAt: Date | null;
  correctionNote: string | null;
}): boolean {
  return (
    row.status === "draft" &&
    row.kind !== "transactional" &&
    row.correctionRequestedAt === null &&
    row.correctionNote === null
  );
}

function withClosesAt(at: Date | null): { amendmentsCloseAt?: string } {
  return at ? { amendmentsCloseAt: at.toISOString() } : {};
}

/** Per assembly counts of `rows` grouped by assemblyId. */
function countsByAssembly(
  rows: { assemblyId: string; total: number }[],
): Map<string, number> {
  return new Map(rows.map((row) => [row.assemblyId, Number(row.total)]));
}

/**
 * For the Secretaría: per assembly, what waits for it. Document counts need
 * document:manage and amendment counts need amendment:review; only
 * assemblies with something pending are listed. The amendment counts match
 * the inbox's "to validate" and "to publish" sections: transactionals
 * waiting for their main authors and late amendments waiting for the
 * assembly wait for someone else, so they are not counted, and, as in the
 * inbox, neither are the amendments of withdrawn or postponed documents.
 */
async function loadWorkReview(
  actor: Actor,
  assemblyRows: AssemblyRow[],
  now: Date,
): Promise<MeWorkReviewDto[]> {
  const manageDocuments = canManageDocuments(actor);
  const reviewAmendments = canReviewAmendments(actor);
  if ((!manageDocuments && !reviewAmendments) || assemblyRows.length === 0)
    return [];
  const ids = assemblyRows.map((row) => row.id);
  const inAssemblies = inArray(documents.assemblyId, ids);
  const empty = Promise.resolve([] as { assemblyId: string; total: number }[]);

  const documentCount = (condition: ReturnType<typeof and>) =>
    db
      .select({ assemblyId: documents.assemblyId, total: count() })
      .from(documents)
      .where(and(inAssemblies, condition))
      .groupBy(documents.assemblyId);
  const amendmentCount = (condition: ReturnType<typeof and>) =>
    db
      .select({ assemblyId: documents.assemblyId, total: count() })
      .from(amendments)
      .innerJoin(documents, eq(documents.id, amendments.documentId))
      .where(
        and(
          inAssemblies,
          visibleDocumentsCondition(actor),
          // As the inbox: not of a withdrawn or postponed document.
          notInArray(documents.status, [...SHELVED_DOCUMENT_STATUSES]),
          condition,
        ),
      )
      .groupBy(documents.assemblyId);

  const [toValidate, overdue, amendmentsToValidate, amendmentsToPublish] =
    await Promise.all([
      manageDocuments
        ? documentCount(eq(documents.status, "submitted"))
        : empty,
      manageDocuments
        ? documentCount(
            and(
              eq(documents.status, "draft"),
              isNotNull(documents.dueAt),
              // isPastDeadline: the deadline's own minute is on time.
              lt(documents.dueAt, deadlineCutoff(now)),
              // Not one sent back for a correction: the tracking counts it
              // under «Corrección», never as overdue (trackingBucket, MAN-6).
              isNull(documents.correctionNote),
              isNull(documents.correctionRequestedAt),
            ),
          )
        : empty,
      reviewAmendments
        ? amendmentCount(
            and(
              eq(amendments.status, "submitted"),
              isNull(amendments.validatedAt),
              // Not a transactional still waiting for its main authors
              // (awaitsAuthors): they answer first.
              notExists(
                db
                  .select({ id: amendmentAcceptances.id })
                  .from(amendmentAcceptances)
                  .where(
                    and(
                      eq(amendmentAcceptances.amendmentId, amendments.id),
                      eq(amendmentAcceptances.role, "author"),
                      ne(amendmentAcceptances.decision, "accepted"),
                    ),
                  ),
              ),
            ),
          )
        : empty,
      reviewAmendments
        ? amendmentCount(
            and(
              isNotNull(amendments.validatedAt),
              isNull(amendments.publishedAt),
              notInArray(amendments.status, [...SETTLED_PRIVATE_STATUSES]),
              // Not a late one waiting for the assembly's decision
              // (awaitsAssemblyDecision): the inbox lists it with the late
              // ones, and treating it publishes it. The three columns are
              // not null, so this is exactly its negation.
              or(
                eq(amendments.late, false),
                ne(amendments.admission, "pending"),
                ne(amendments.status, "submitted"),
              ),
            ),
          )
        : empty,
    ]);

  const maps = {
    documentsToValidate: countsByAssembly(toValidate),
    documentsOverdue: countsByAssembly(overdue),
    amendmentsToValidate: countsByAssembly(amendmentsToValidate),
    amendmentsToPublish: countsByAssembly(amendmentsToPublish),
  };
  const result: MeWorkReviewDto[] = [];
  for (const assembly of assemblyRows) {
    const counts: ReviewCounts = {
      documentsToValidate: maps.documentsToValidate.get(assembly.id) ?? 0,
      amendmentsToValidate: maps.amendmentsToValidate.get(assembly.id) ?? 0,
      amendmentsToPublish: maps.amendmentsToPublish.get(assembly.id) ?? 0,
      documentsOverdue: maps.documentsOverdue.get(assembly.id) ?? 0,
    };
    if (hasPendingReview(counts)) {
      result.push({ assembly: assemblyRef(assembly), ...counts });
    }
  }
  return result;
}

/**
 * Published documents of these assemblies with no final vote yet. The
 * notices read the same for a party's «Te toca responder»
 * (partyAnswerStands in news.ts).
 */
function openPublishedDocuments(assemblyIds: string[]) {
  return and(
    inArray(documents.assemblyId, assemblyIds),
    eq(documents.status, "published"),
    isNull(documents.finalVoteId),
    isNull(documents.consolidatedVersionId),
  );
}

/**
 * For the main presenter: published documents its member presents as main
 * presenter, not voted yet, with amendments it can answer now
 * (countPositionsPending over the amendments the actor can see). Documents
 * with nothing to answer are left out.
 */
async function loadWorkProponent(
  actor: Actor,
  assemblyRows: AssemblyRow[],
): Promise<MeWorkProponentDto[]> {
  if (!actor.memberId || assemblyRows.length === 0) return [];
  const byId = new Map(assemblyRows.map((row) => [row.id, row]));
  const rows = await db
    .select({
      id: documents.id,
      slug: documents.slug,
      title: documents.title,
      assemblyId: documents.assemblyId,
      acceptedAmendments: documents.acceptedAmendments,
    })
    .from(documents)
    .where(
      and(
        openPublishedDocuments([...byId.keys()]),
        eq(documents.proponentMemberId, actor.memberId),
      ),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id));
  if (rows.length === 0) return [];

  // Every one of these documents has the actor's member as main presenter.
  const presenters = {
    proponentMemberId: actor.memberId,
    coProponentMemberIds: [],
  };
  const submitted = (
    await findSubmittedAmendments(rows.map((row) => row.id))
  ).filter((row) => canSeeLoadedAmendment(actor, row, presenters));
  const result: MeWorkProponentDto[] = [];
  for (const row of rows) {
    const positionsPending = countPositionsPending(
      submitted
        .filter((amendment) => amendment.documentId === row.id)
        .map((amendment) => ({
          status: amendment.status,
          admission: amendment.admission,
          validatedAt: amendment.validatedAt,
          publishedAt: amendment.publishedAt,
          approvalMethod: amendment.approvalMethod,
          authorsApproval: authorsApproval(amendment),
          // The actor's own member presents every one of these documents.
          presenterSeesValidated: actor.memberKind === "executive",
          position: amendment.position?.position ?? null,
        })),
      row.acceptedAmendments,
    );
    if (positionsPending === 0) continue;
    const assembly = byId.get(row.assemblyId)!;
    result.push({
      assembly: assemblyRef(assembly),
      document: { id: row.id, slug: row.slug, title: row.title },
      positionsPending,
      answerBy: proponentAnswerBy(assembly),
    });
  }
  return byAssemblyOrder(result, assemblyRows);
}

/**
 * Transactionals waiting for the actor's member to accept or reject them:
 * it is the main author of an amendment they would replace and has not
 * answered yet. With the amendments of the member each one replaces.
 */
async function loadWorkAcceptances(
  actor: Actor,
  assemblyRows: AssemblyRow[],
): Promise<MeWorkAcceptanceDto[]> {
  if (!actor.memberId || assemblyRows.length === 0) return [];
  const byId = new Map(assemblyRows.map((row) => [row.id, row]));
  const documentRows = await db
    .select({
      id: documents.id,
      slug: documents.slug,
      title: documents.title,
      assemblyId: documents.assemblyId,
      proponentMemberId: documents.proponentMemberId,
    })
    .from(documents)
    .where(openPublishedDocuments([...byId.keys()]))
    .orderBy(asc(documents.createdAt), asc(documents.id))
    .then((list) => withCoPresenterIds(db, list));
  const documentById = new Map(documentRows.map((row) => [row.id, row]));
  const transactionals = (
    await findTransactionalsAwaitingMember(
      documentRows.map((row) => row.id),
      actor.memberId,
    )
  ).filter((row) => {
    const document = documentById.get(row.documentId);
    return (
      document !== undefined && canSeeLoadedAmendment(actor, row, document)
    );
  });
  if (transactionals.length === 0) return [];
  const replaces = await membersSourcesOf(transactionals, actor.memberId);

  const result: MeWorkAcceptanceDto[] = [];
  for (const document of documentRows) {
    for (const transactional of transactionals) {
      if (transactional.documentId !== document.id) continue;
      result.push({
        assembly: assemblyRef(byId.get(document.assemblyId)!),
        document: {
          id: document.id,
          slug: document.slug,
          title: document.title,
        },
        transactional: { id: transactional.id, code: transactional.code },
        // An executive area reads as "CEA" to whoever may not see the areas.
        proposedBy: redactMemberOrNull(
          actor,
          transactional.authors.find(
            (author) => author.memberId === loadedMainAuthor(transactional),
          )?.member,
        ),
        replaces: replaces.get(transactional.id) ?? [],
      });
    }
  }
  return byAssemblyOrder(result, assemblyRows);
}

/**
 * GET /api/me/work: across the assemblies that are not closed and that the
 * actor can see, the documents their member presents, the amendments it
 * wrote that are not decided yet, what it has to answer as main presenter
 * and as main author and, for the Secretaría, what waits for it. What
 * others decided about its work is in the notices (GET /api/me/notices).
 */
export async function loadMeWork(actor: Actor): Promise<MeWorkDto> {
  const assemblyRows = await loadWorkAssemblies(actor);
  const now = new Date();
  const [
    workDocuments,
    workAmendments,
    review,
    proponent,
    acceptances,
    signing,
  ] = await Promise.all([
    loadWorkDocuments(actor, assemblyRows, now),
    loadWorkAmendments(actor, assemblyRows),
    loadWorkReview(actor, assemblyRows, now),
    loadWorkProponent(actor, assemblyRows),
    loadWorkAcceptances(actor, assemblyRows),
    // Its own assemblies: closed ones too (loadWorkSigning).
    loadWorkSigning(actor),
  ]);
  return {
    documents: workDocuments,
    amendments: workAmendments,
    review,
    proponent,
    acceptances,
    signing,
  };
}
