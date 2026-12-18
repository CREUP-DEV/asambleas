import { fail } from "../core/http";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Tx } from "../../db/types";
import { amendmentAcceptances, amendments, documents } from "../../db/schema";
import type { AcceptedAmendmentRule } from "../../../shared/constants/domain";
import {
  UNOPEN_SOURCE_MESSAGES,
  transactionalSourcesMessage,
  unopenSourcesMessage,
} from "./reviewState";
import {
  competingTransactionalIds,
  loadSourceMap,
} from "./transactionalClosure";
import { unique } from "./amendmentRules";
import { assertNotVoted } from "./amendmentContext";

/**
 * Row locks for amendment writes (part of amendments.ts, MAN-11): the
 * document, the amendments, their parties and the transactionals that
 * compete over them.
 */

/**
 * Re-reads the document under a row lock and refuses once its final vote is
 * recorded, so the "already voted" guard holds against a concurrent final
 * vote (recordFinalVote locks the row with no key update).
 * - `no key update` also serializes numbering and block re-ids per document,
 *   and requires the document to be still published.
 * - `share` only holds a concurrent final vote off until this transaction
 *   commits; several amendment changes may hold it at once.
 * Neither blocks the foreign key checks of rows that reference the document.
 * A transaction takes it once, in one mode, after the assembly share lock
 * when it moves the projection and before any amendment row lock ("Row
 * locks" in documents.ts).
 * Returns the agenda item of the locked row: a vote that moves the
 * projection uses it, not the one read before the transaction, since the
 * document may have moved in between. Its own amendment dates too, for a
 * presentation judged against the deadline in force (submitAmendment).
 */
export async function lockDocument(
  tx: Tx,
  documentId: string,
  mode: "no key update" | "share" = "no key update",
): Promise<{
  agendaItemId: string | null;
  rule: AcceptedAmendmentRule;
  amendmentsOpenAt: Date | null;
  amendmentsCloseAt: Date | null;
}> {
  const row = await lockDocumentRow(tx, documentId, mode);
  assertNotVoted(row);
  if (mode === "no key update" && row.status !== "published") {
    fail(409, "El documento no admite enmiendas");
  }
  return {
    agendaItemId: row.agendaItemId,
    rule: row.acceptedAmendments,
    amendmentsOpenAt: row.amendmentsOpenAt,
    amendmentsCloseAt: row.amendmentsCloseAt,
  };
}

/**
 * The document row under a row lock (lockDocument), without refusing a
 * voted one: publishing still runs after the final vote, and only needs to
 * know whether the answers are closed (`voted`) and the document's rule.
 */
export async function lockDocumentRow(
  tx: Tx,
  documentId: string,
  mode: "no key update" | "share",
) {
  const [row] = await tx
    .select({
      status: documents.status,
      finalVoteId: documents.finalVoteId,
      consolidatedVersionId: documents.consolidatedVersionId,
      agendaItemId: documents.agendaItemId,
      acceptedAmendments: documents.acceptedAmendments,
      amendmentsOpenAt: documents.amendmentsOpenAt,
      amendmentsCloseAt: documents.amendmentsCloseAt,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .for(mode);
  if (!row) fail(404, "Documento no encontrado");
  return row;
}

/**
 * Locks amendment rows of the document in id order. Taking every row a
 * transaction needs in one ordered pass keeps two transactions (say, the
 * approvals of T1 and of a transactional over T1) from waiting on each other.
 * No key update leaves the foreign key checks of relations, sources and
 * positions free, since the locked rows only change status and outcome
 * fields, never their key.
 */
export function lockAmendments(tx: Tx, documentId: string, ids: string[]) {
  return selectAmendmentRows(tx, documentId, ids).for("no key update");
}

/** What lockAmendments reads of each row. */
const LOCKED_AMENDMENT_COLUMNS = {
  id: amendments.id,
  kind: amendments.kind,
  code: amendments.code,
  status: amendments.status,
  admission: amendments.admission,
  late: amendments.late,
  validatedAt: amendments.validatedAt,
  publishedAt: amendments.publishedAt,
  decidedAt: amendments.decidedAt,
  approvalMethod: amendments.approvalMethod,
  outcomeVoteId: amendments.outcomeVoteId,
};

function selectAmendmentRows(tx: Tx, documentId: string, ids: string[]) {
  return tx
    .select(LOCKED_AMENDMENT_COLUMNS)
    .from(amendments)
    .where(
      and(eq(amendments.documentId, documentId), inArray(amendments.id, ids)),
    )
    .orderBy(asc(amendments.id))
    .$dynamic();
}

/**
 * The rows of amendments this transaction already locked (lockAmendments),
 * read again after it changed them: the locked snapshot still shows them
 * as they were before.
 */
export function rereadLocked(tx: Tx, documentId: string, ids: string[]) {
  if (ids.length === 0) return Promise.resolve([] as LockedAmendment[]);
  return selectAmendmentRows(tx, documentId, ids);
}

export type LockedAmendment = Awaited<
  ReturnType<typeof lockAmendments>
>[number];

/**
 * Locks the direct sources of a transactional (plus `alsoLock`, in the same
 * ordered pass) and fails 409 unless every one is still open (submitted,
 * admitted, undecided). The message says what is missing: the Secretaría's
 * validation, the Mesa's admission, or nothing to do because one is decided
 * (unopenSourcesMessage). With `publishedSources` (presenting a
 * transactional), they must also be published (transactionalSourcesMessage).
 * Returns the locked rows by id.
 */
export async function lockOpenSources(
  tx: Tx,
  documentId: string,
  sourceIds: string[],
  alsoLock: string[] = [],
  publishedSources = false,
): Promise<Map<string, LockedAmendment>> {
  const ids = unique([...sourceIds, ...alsoLock]);
  if (ids.length === 0) return new Map();
  const rows = await lockAmendments(tx, documentId, ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const sources = sourceIds.map((id) => byId.get(id));
  if (sources.some((row) => row === undefined)) {
    fail(409, UNOPEN_SOURCE_MESSAGES.decided);
  }
  const present = sources.filter((row) => row !== undefined);
  const message =
    (publishedSources ? transactionalSourcesMessage(present) : null) ??
    unopenSourcesMessage(present);
  if (message) fail(409, message);
  return byId;
}

/**
 * The acceptance rows of these transactionals, locked after their amendment
 * rows ("Row locks"): `share` to read them, `no key update` to answer.
 */
export function lockParties(
  tx: Tx,
  amendmentIds: string[],
  mode: "share" | "no key update",
) {
  return tx
    .select({
      id: amendmentAcceptances.id,
      amendmentId: amendmentAcceptances.amendmentId,
      memberId: amendmentAcceptances.memberId,
      role: amendmentAcceptances.role,
      decision: amendmentAcceptances.decision,
    })
    .from(amendmentAcceptances)
    .where(inArray(amendmentAcceptances.amendmentId, amendmentIds))
    .orderBy(asc(amendmentAcceptances.id))
    .for(mode);
}

/** The other transactionals over some amendments, and every source edge. */
export interface Competitors {
  sourceMap: Map<string, string[]>;
  ids: string[];
}

/**
 * The other transactionals of the document over the amendments a
 * transactional groups (competingTransactionalIds), to lock in the same
 * ordered pass as the transactional and its sources and hand to
 * replaceSources. Read after the document lock: presenting a transactional
 * takes the document NO KEY UPDATE, which waits for the SHARE of the paths
 * that replace sources, so none appears before they are locked.
 */
export async function findCompetitors(
  tx: Tx,
  documentId: string,
  transactionalId: string | null,
  sourceIds: string[],
): Promise<Competitors> {
  if (sourceIds.length === 0) return { sourceMap: new Map(), ids: [] };
  const sourceMap = await loadSourceMap(tx, documentId);
  return {
    sourceMap,
    ids: competingTransactionalIds(sourceMap, transactionalId, sourceIds),
  };
}

/** The locked rows of the competitors, for replaceSources. */
export function lockedCompetitors(
  competitors: Competitors,
  locked: Iterable<LockedAmendment>,
): { sourceMap: Map<string, string[]>; rows: LockedAmendment[] } {
  const ids = new Set(competitors.ids);
  return {
    sourceMap: competitors.sourceMap,
    rows: [...locked].filter((row) => ids.has(row.id)),
  };
}
