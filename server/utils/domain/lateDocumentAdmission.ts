import { sql } from "drizzle-orm";
import { fail } from "../core/http";
import { db } from "../../db";
import { decisions, votes } from "../../db/schema";
import { cuid } from "../../db/schema/common";
import type {
  LateDocumentDecisionBody,
  LateDocumentDecisionDto,
} from "~~/shared/types/api";
import {
  DOCUMENT_LATE_DECIDED_REASON,
  DOCUMENT_LATE_NOT_VOTED_REASON,
  DOCUMENT_NOT_LATE_REASON,
  DOCUMENT_NOT_PUBLISHED_REASON,
  DOCUMENT_VOTED_REASON,
  DOCUMENT_WITHDRAWN_REASON,
} from "~~/shared/constants/errorReasons";
import { isPublicDocumentStatus } from "~~/shared/utils/agendaSubmissions";
import {
  lateDocumentDecisionKind,
  lateDocumentOutcome,
} from "~~/shared/utils/lateDocument";
import { canModerate } from "./actor";
import { evaluateVoteInput } from "./amendments";
import {
  assemblySettings,
  loadLateStanding,
  lockDocument,
  pointLiveVote,
  shareLockAssembly,
  type DocumentRouteContext,
} from "./documents";
import { recordEvent } from "./events";
import { withHeadcount } from "./headcounts";
import { assertSessionOpen } from "./sessionOpen";
import { toVoteDto, type VoteRow } from "./votes";

/**
 * The assembly treats a document that came in late, or not (owner's
 * decision of 2026-12-16; UXS-5, docs/documents.md «Late documents»): the
 * Mesa records it from the console, in session, by itself, as the
 * Secretaría, by assent or by a vote, as it does for late amendments
 * (decideAmendmentAdmission). The RRI 2025 (art. 13.1.b) and the RFAG 2025
 * (art. 10.1.b) put late documents to the assembly.
 *
 * - Only a document put to a final vote (`voted`: 409
 *   DOCUMENT_LATE_NOT_VOTED_REASON otherwise, owner's decision of
 *   2026-12-17) that came in late as its summary reads it and is not a
 *   report (loadLateStanding): 409 DOCUMENT_NOT_LATE_REASON otherwise. It must be public (published or
 *   postponed: the room reads what it decides on) and have no final vote.
 * - The decision in force is the latest (loadLateStanding): asking
 *   again for what is in force answers 409 DOCUMENT_LATE_DECIDED_REASON; the
 *   opposite corrects a mistake, recorded too.
 * - A vote that does not pass means the opposite (lateDocumentOutcome).
 * - Until «Tratarlo» its final vote waits (recordFinalVote: 409
 *   DOCUMENT_LATE_UNDECIDED_REASON while undecided,
 *   DOCUMENT_NOT_TREATED_REASON after «No tratarlo»). «No tratarlo» changes
 *   nothing else: no new status, its amendments as they were. Postponing it
 *   is still the Secretaría's status change.
 *
 * Records a `decisions` row (`admit_late_document` or
 * `inadmission_document`, `subjectIds` the document's id), its vote
 * (subject `decision`) and the events `vote_recorded`, `decision_recorded`
 * and `document_late_treated` or `document_late_not_treated` on the
 * document, which the agenda follows. A vote goes on screen only from the
 * console that controls the projection. Locks: the assembly FOR SHARE
 * (always: the session is checked under it), then the document NO KEY
 * UPDATE, which serializes two decisions on it ("Row locks").
 */
export async function decideLateDocument(
  ctx: DocumentRouteContext,
  body: LateDocumentDecisionBody,
  options: { controlsProjection?: boolean } = {},
): Promise<LateDocumentDecisionDto> {
  const { actor, assembly } = ctx;
  if (!canModerate(actor)) {
    fail(403, "No tienes permiso para anotar esta decisión");
  }
  assertSessionOpen(assembly.status);
  const voted = body.method === "vote" ? (body.vote ?? null) : null;
  if (body.method === "vote" && !voted) fail(422, "Falta la votación");

  const result = await db.transaction(async (tx) => {
    const lockedAssembly = await shareLockAssembly(tx, assembly.id);
    if (!lockedAssembly) fail(404, "Asamblea no encontrada");
    assertSessionOpen(lockedAssembly.status);
    const settings = assemblySettings(lockedAssembly);
    // The members present come from the Mesa's latest headcount unless typed.
    const based = voted
      ? await withHeadcount(tx, assembly.id, voted, settings)
      : null;
    const evaluated = based ? evaluateVoteInput(based.vote, settings) : null;

    const document = await lockDocument(tx, ctx.document.id);
    if (!isPublicDocumentStatus(document.status)) {
      fail(409, "El documento no es público", {
        reason:
          document.status === "withdrawn"
            ? DOCUMENT_WITHDRAWN_REASON
            : DOCUMENT_NOT_PUBLISHED_REASON,
      });
    }
    if (document.finalVoteId) {
      fail(409, "El documento ya se ha votado", {
        reason: DOCUMENT_VOTED_REASON,
      });
    }
    // Only what the assembly votes on (owner's decision of 2026-12-17): a
    // candidacy, a venue or an «other» document is not voted by itself, so
    // the decision would hold nothing back.
    if (!document.voted) {
      fail(409, "Este documento no se vota: no hay que decidir si se trata", {
        reason: DOCUMENT_LATE_NOT_VOTED_REASON,
      });
    }
    // As its summary reads it (buildDocumentSummaries), reports exempt.
    const standing = await loadLateStanding(tx, document);
    if (!standing.needsDecision) {
      fail(409, "El documento no llegó fuera de plazo", {
        reason: DOCUMENT_NOT_LATE_REASON,
      });
    }
    if (standing.decision === body.decision) {
      fail(409, "La decisión ya está anotada", {
        reason: DOCUMENT_LATE_DECIDED_REASON,
      });
    }

    const decisionId = cuid();
    let voteRow: VoteRow | undefined;
    if (evaluated && based) {
      [voteRow] = await tx
        .insert(votes)
        .values({
          assemblyId: assembly.id,
          subjectType: "decision",
          subjectId: decisionId,
          method: based.vote.method,
          inFavor: based.vote.inFavor ?? 0,
          against: based.vote.against ?? 0,
          abstentions: based.vote.abstentions ?? 0,
          blank: based.vote.blank ?? 0,
          invalid: based.vote.invalid ?? 0,
          notCast: based.vote.notCast ?? 0,
          present: based.vote.present ?? null,
          headcountId: based.headcountId,
          ballots: based.ballots ?? null,
          majority: evaluated.majority,
          result: evaluated.outcome.result,
          note: based.vote.note ?? null,
          recordedByUserId: actor.user.id,
        })
        .returning();
    }
    const kind = lateDocumentDecisionKind(body.decision);
    const [decision] = await tx
      .insert(decisions)
      .values({
        id: decisionId,
        assemblyId: assembly.id,
        kind,
        method: body.method,
        voteId: voteRow?.id ?? null,
        subjectIds: [document.id],
        note: body.note ?? null,
        decidedByUserId: actor.user.id,
        // The insert's own time, taken under the document's lock: a
        // correction that waited for the decision it corrects is later
        // than it, never the transaction's start (latestLateDocumentDecision).
        decidedAt: sql`clock_timestamp()`,
      })
      .returning();
    const outcome = lateDocumentOutcome(kind, voteRow?.result ?? null);

    if (voteRow) {
      await recordEvent(tx, {
        assemblyId: assembly.id,
        documentId: document.id,
        entityType: "vote",
        entityId: voteRow.id,
        type: "vote_recorded",
        payload: {
          subjectType: "decision",
          subjectId: decisionId,
          result: voteRow.result,
        },
        actor,
      });
    }
    await recordEvent(tx, {
      assemblyId: assembly.id,
      documentId: document.id,
      entityType: "decision",
      entityId: decisionId,
      type: "decision_recorded",
      payload: { kind, method: body.method, subjectIds: [document.id] },
      actor,
    });
    // On the document, so its summary in every agenda is read again.
    await recordEvent(tx, {
      assemblyId: assembly.id,
      documentId: document.id,
      entityType: "document",
      entityId: document.id,
      type:
        outcome === "treated"
          ? "document_late_treated"
          : "document_late_not_treated",
      payload: {
        decisionId,
        method: body.method,
        ...(voteRow ? { voteId: voteRow.id, voteResult: voteRow.result } : {}),
      },
      actor,
    });
    // On screen only from the console that controls the projection, with
    // the document it decides on.
    const projected =
      voteRow && options.controlsProjection
        ? await pointLiveVote(tx, {
            assemblyId: assembly.id,
            voteId: voteRow.id,
            actor,
            subject: {
              documentId: document.id,
              agendaItemId: document.agendaItemId,
              amendmentId: null,
            },
          })
        : false;
    return { decision: decision!, voteRow, outcome, projected };
  });

  return {
    decision: {
      id: result.decision.id,
      kind: result.decision.kind,
      method: result.decision.method,
      subjectIds: result.decision.subjectIds,
      note: result.decision.note,
      vote: result.voteRow ? toVoteDto(result.voteRow) : null,
      decidedAt: result.decision.decidedAt.toISOString(),
    },
    outcome: result.outcome,
    documentId: ctx.document.id,
    projected: result.projected,
  };
}
