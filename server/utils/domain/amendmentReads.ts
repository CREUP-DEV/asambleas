import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { db } from "../../db";
import type { Executor } from "../../db/types";
import {
  amendmentAcceptances,
  amendments,
  events,
  members,
  roles,
  users,
} from "../../db/schema";
import type { EventDto } from "../../../shared/types/api";
import { loadExecutiveMask } from "./executiveMembers";
import { MEMBER_REF_COLUMNS } from "../members/dto";
import {
  impersonatedByFor,
  loadImpersonators,
  seesImpersonator,
} from "./impersonators";
import {
  authorsApproval,
  awaitsAssemblyDecision,
  awaitsAuthors,
  awaitsPartyAnswer,
  awaitsPublication,
  awaitsValidation,
} from "./reviewState";
import { eventActorOffice } from "./eventOffice";
import {
  redactCorrectionNote,
  redactOfficeEventActor,
  redactPayloadMembers,
} from "./visibility";
import { redactAmendmentEventPayload, unique } from "./amendmentRules";
import {
  type AmendmentContext,
  canReadCorrection,
  findAmendments,
  type LoadedAmendment,
  loadedMainAuthor,
  partiesOf,
  type SheetLoadedAmendment,
} from "./amendmentContext";
import { loadSourceStates, transactionalSourcesOpen } from "./amendmentDtos";

/**
 * Amendment lookups for other modules (part of amendments.ts, MAN-11):
 * the Secretaría's queue, the news, the control sheet and the export read
 * through them; and an amendment's history.
 */

/**
 * Amendments of these documents for the Secretaría's validation inbox, in
 * text order:
 * - to validate (awaitsValidation);
 * - to publish (awaitsPublication);
 * - late ones it validated, published or not, still waiting for the
 *   assembly's decision (awaitsAssemblyDecision);
 * - read only, transactionals proposed by a member that their main authors
 *   have not all accepted yet (awaitsAuthors), so it sees what is about to
 *   reach it.
 */
export async function findAmendmentsAwaitingReview(
  documents: { id: string }[],
): Promise<LoadedAmendment[]> {
  if (documents.length === 0) return [];
  const rows = await findAmendments(
    db,
    and(
      inArray(
        amendments.documentId,
        documents.map((document) => document.id),
      ),
      ne(amendments.status, "draft"),
      or(
        isNull(amendments.publishedAt),
        and(
          eq(amendments.late, true),
          eq(amendments.admission, "pending"),
          eq(amendments.status, "submitted"),
          isNotNull(amendments.validatedAt),
        ),
      ),
    ),
  );
  return rows.filter((row) => {
    const fields = { ...row, authorsApproval: authorsApproval(row) };
    return (
      awaitsValidation(fields) ||
      awaitsPublication(fields) ||
      awaitsAssemblyDecision(fields) ||
      awaitsAuthors(fields)
    );
  });
}

/**
 * Amendments of these documents the Secretaría validated and published that
 * are still undecided, for «Publicadas» in the validation inbox (user's
 * decision of 2026-11-20), where a validation made by mistake is taken
 * back. Late ones still waiting for the assembly's decision are left out:
 * «Fuera de plazo» lists them. Whether each can go back is the DTO's
 * `can.unvalidate`, which the caller checks.
 */
export async function findValidatedPublishedAmendments(
  documents: { id: string }[],
): Promise<LoadedAmendment[]> {
  if (documents.length === 0) return [];
  const rows = await findAmendments(
    db,
    and(
      inArray(
        amendments.documentId,
        documents.map((document) => document.id),
      ),
      eq(amendments.status, "submitted"),
      isNotNull(amendments.validatedAt),
      isNotNull(amendments.publishedAt),
    ),
  );
  return rows.filter((row) => !awaitsAssemblyDecision(row));
}

/**
 * Submitted transactionals of these documents (published, not voted) in
 * which the member is a party still to answer, for the home page: only the
 * ones it can still answer (awaitsPartyAnswer). Those that can no longer go
 * through (one of the amendments they group is decided or replaced by
 * another transactional: transactionalSourcesOpen) are left out, as the
 * ones already closed are.
 */
export async function findTransactionalsAwaitingMember(
  documentIds: string[],
  memberId: string,
): Promise<LoadedAmendment[]> {
  if (documentIds.length === 0) return [];
  const rows = await findAmendments(
    db,
    and(
      inArray(amendments.documentId, documentIds),
      eq(amendments.kind, "transactional"),
      eq(amendments.status, "submitted"),
      exists(
        db
          .select({ id: amendmentAcceptances.id })
          .from(amendmentAcceptances)
          .where(
            and(
              eq(amendmentAcceptances.amendmentId, amendments.id),
              eq(amendmentAcceptances.memberId, memberId),
              eq(amendmentAcceptances.role, "author"),
              eq(amendmentAcceptances.decision, "pending"),
            ),
          ),
      ),
    ),
  );
  const states = await loadSourceStates(rows);
  return rows.filter((row) =>
    awaitsPartyAnswer({
      status: row.status,
      memberId,
      parties: partiesOf(row),
      sourcesOpen: transactionalSourcesOpen(row, states),
      voted: false,
    }),
  );
}

/**
 * The amendments a transactional would replace that the member presents as
 * main author (or, for older rows, authors): why it is a party.
 */
export async function membersSourcesOf(
  transactionals: LoadedAmendment[],
  memberId: string,
): Promise<Map<string, { id: string; code: string | null }[]>> {
  const sourceIds = unique(
    transactionals.flatMap((row) => row.sources.map((s) => s.sourceId)),
  );
  const result = new Map<string, { id: string; code: string | null }[]>();
  if (sourceIds.length === 0) return result;
  const sources = await findAmendmentsByIds(db, sourceIds);
  const byId = new Map(sources.map((row) => [row.id, row]));
  for (const transactional of transactionals) {
    const own = transactional.sources
      .map((source) => byId.get(source.sourceId))
      .filter((row): row is LoadedAmendment => row !== undefined);
    const main = own.filter((row) => loadedMainAuthor(row) === memberId);
    const listed =
      main.length > 0
        ? main
        : own.filter((row) =>
            row.authors.some((author) => author.memberId === memberId),
          );
    result.set(
      transactional.id,
      listed.map((row) => ({ id: row.id, code: row.code })),
    );
  }
  return result;
}

/**
 * These amendments with their authors, acceptances and position. A caller
 * inside a transaction passes it, so the read does not take a second
 * connection from the pool (the email outbox, SRV-7).
 */
export async function findAmendmentsByIds(
  executor: Executor,
  ids: string[],
): Promise<LoadedAmendment[]> {
  if (ids.length === 0) return [];
  return findAmendments(executor, inArray(amendments.id, ids));
}

/**
 * These amendments as findAmendmentsByIds loads them, without the texts
 * only an amendment's own pages read: its operations, justification,
 * correction and outcome notes, and its answer's comment. For the notices
 * («Avisos», news.ts), which read them for a presenter of a document with
 * some 150 amendments, or for the Mesa, on every read.
 */
export async function findAmendmentSummariesByIds(ids: string[]) {
  if (ids.length === 0) return [];
  return db.query.amendments.findMany({
    where: inArray(amendments.id, ids),
    columns: {
      ops: false,
      justification: false,
      correctionNote: false,
      outcomeNote: false,
    },
    // As findAmendments.
    with: {
      authors: { with: { member: { columns: MEMBER_REF_COLUMNS } } },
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
      position: { columns: { comment: false } },
    },
    orderBy: [
      asc(amendments.positionKey),
      asc(amendments.number),
      asc(amendments.createdAt),
    ],
  });
}

/**
 * Presented, undecided amendments of these documents (status submitted), in
 * text order, with their authors, acceptances and position. Callers filter
 * them by visibility.
 */
export async function findSubmittedAmendments(
  documentIds: string[],
): Promise<LoadedAmendment[]> {
  if (documentIds.length === 0) return [];
  return findAmendments(
    db,
    and(
      inArray(amendments.documentId, documentIds),
      eq(amendments.status, "submitted"),
    ),
  );
}

/**
 * Every amendment of these documents past draft, in text order, with their
 * authors, acceptances and position, without their text (`ops`, `meta`,
 * `justification`): the control sheet reads none of it, and with a few
 * hundred amendments those are most of what each read would bring (HOJ-3).
 * The relations are findAmendments'. Callers filter them by visibility.
 */
export async function findPresentedAmendments(
  documentIds: string[],
): Promise<SheetLoadedAmendment[]> {
  if (documentIds.length === 0) return [];
  return db.query.amendments.findMany({
    where: and(
      inArray(amendments.documentId, documentIds),
      ne(amendments.status, "draft"),
    ),
    columns: { ops: false, meta: false, justification: false },
    with: {
      authors: { with: { member: { columns: MEMBER_REF_COLUMNS } } },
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

// History --------------------------------------------------------------------

export async function amendmentHistory(
  ctx: AmendmentContext,
): Promise<EventDto[]> {
  const rows = await db
    .select({
      id: events.id,
      type: events.type,
      entityType: events.entityType,
      entityId: events.entityId,
      payload: events.payload,
      createdAt: events.createdAt,
      actorUserId: events.actorUserId,
      impersonationId: events.impersonationId,
      // The intranet's name (role sync), not the Google display name.
      actorName: sql<
        string | null
      >`coalesce(${users.externalName}, ${users.name})`,
      memberId: members.id,
      memberAcronym: members.acronym,
      memberName: members.name,
      memberKind: members.kind,
      // The office of an event recorded before it kept one (eventActorOffice).
      actorRole: roles.name,
    })
    .from(events)
    .leftJoin(users, eq(users.id, events.actorUserId))
    .leftJoin(roles, eq(roles.id, users.roleId))
    .leftJoin(members, eq(members.id, events.actorMemberId))
    .where(
      and(
        eq(events.assemblyId, ctx.assembly.id),
        eq(events.entityType, "amendment"),
        eq(events.entityId, ctx.amendment.id),
      ),
    )
    .orderBy(asc(events.createdAt), asc(events.id));

  const notesVisible = canReadCorrection(ctx.actor, ctx.amendment);
  // Payloads name members by id: the areas read as one for those who may
  // not see them.
  const mask = await loadExecutiveMask(db, ctx.actor);
  // An Admin's act as an account names the Admin to that account and Admins.
  const impersonators = await loadImpersonators(
    rows
      .filter((row) => seesImpersonator(ctx.actor, row.actorUserId))
      .map((row) => row.impersonationId),
  );
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    entityType: row.entityType,
    entityId: row.entityId,
    payload: redactPayloadMembers(
      mask,
      redactCorrectionNote(
        row.type,
        redactAmendmentEventPayload(
          row.type,
          row.payload,
          ctx.positionsVisible,
        ),
        notesVisible,
      ),
    ),
    // Neither the area nor the person who acted for it, for those who may
    // not see the areas; the office, when one did it (SEG-6).
    ...redactOfficeEventActor(
      ctx.actor,
      {
        actorName: row.actorName,
        actorMember:
          row.memberId && row.memberAcronym && row.memberName && row.memberKind
            ? {
                id: row.memberId,
                acronym: row.memberAcronym,
                name: row.memberName,
                kind: row.memberKind,
              }
            : null,
      },
      eventActorOffice(row.type, row.payload, row.actorRole),
    ),
    impersonatedBy: impersonatedByFor(ctx.actor, row, impersonators),
    createdAt: row.createdAt.toISOString(),
  }));
}
