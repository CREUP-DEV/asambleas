import { and, eq, inArray, sql } from "drizzle-orm";
import { decisions, votes } from "../../db/schema";
import {
  LATE_DOCUMENT_DECISION_KINDS,
  type LateDocumentDecision,
} from "~~/shared/constants/domain";
import { latestLateDocumentDecision } from "~~/shared/utils/lateDocument";
import type { Executor } from "../../db/types";

/**
 * What the assembly decided on each late document of `documentIds`
 * (owner's decision of 2026-12-16; shared/utils/lateDocument.ts): the
 * latest decision recorded on it, read through its vote when it was voted.
 * A document with none is left out. Its own module, with no imports of the
 * domain, so documents.ts (the summaries, the final vote) and the writer
 * (lateDocumentAdmission.ts) both read it. Each such decision names one
 * document (`subjectIds[0]`).
 */
export async function loadLateDocumentDecisions(
  executor: Executor,
  assemblyIds: readonly string[],
  documentIds: readonly string[],
): Promise<Map<string, LateDocumentDecision>> {
  const result = new Map<string, LateDocumentDecision>();
  if (assemblyIds.length === 0 || documentIds.length === 0) return result;
  const subject = sql<string>`${decisions.subjectIds}->>0`;
  const rows = await executor
    .select({
      id: decisions.id,
      kind: decisions.kind,
      documentId: subject,
      decidedAt: decisions.decidedAt,
      voteResult: votes.result,
    })
    .from(decisions)
    .leftJoin(votes, eq(votes.id, decisions.voteId))
    .where(
      and(
        inArray(decisions.assemblyId, [...new Set(assemblyIds)]),
        inArray(decisions.kind, [...LATE_DOCUMENT_DECISION_KINDS]),
        inArray(subject, [...new Set(documentIds)]),
      ),
    );
  const byDocument = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = byDocument.get(row.documentId) ?? [];
    list.push(row);
    byDocument.set(row.documentId, list);
  }
  for (const [documentId, list] of byDocument) {
    const decided = latestLateDocumentDecision(
      list.map((row) => ({
        id: row.id,
        kind: row.kind as (typeof LATE_DOCUMENT_DECISION_KINDS)[number],
        voteResult: row.voteResult ?? null,
        decidedAt: row.decidedAt,
      })),
    );
    if (decided) result.set(documentId, decided);
  }
  return result;
}
