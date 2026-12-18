import { fail } from "../core/http";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "../../db";
import type { Tx } from "../../db/types";
import {
  amendments,
  decisions,
  documents,
  events,
  votes,
} from "../../db/schema";
import { cuid } from "../../db/schema/common";
import type { AdmissionBody } from "../../../shared/types/api";
import { admissionEligible } from "../../../shared/utils/amendmentStateRules";
import {
  amendmentWindow,
  type Milestones,
} from "../../../shared/utils/calendar";
import { STALE_WRITE_DATA } from "../optimisticLock";
import { canModerate, canReviewAmendments, type Actor } from "./actor";
import { pointLiveVote, shareLockAssembly } from "./documents";
import { recordEvent } from "./events";
import { toVoteDto, type VoteRow } from "./votes";
import { loadAnswersOnValidation } from "./executiveMembers";
import { withHeadcount } from "./headcounts";
import { loadCoProponentIds } from "./presenters";
import { documentVoted } from "./documentGates";
import {
  admissionNeedsValidation,
  deadlineExtended,
  lateClearedByExtension,
} from "./reviewState";
import {
  loadSourceMap,
  proposedAcceptanceLockIds,
  restoreLockIds,
  transactionalsOverIds,
} from "./transactionalClosure";
import {
  type AmendmentAdmissionResult,
  iso,
  unique,
  voteCounts,
} from "./amendmentRules";
import {
  type AssemblyRow,
  assertNotFinal,
  buildDocumentAmendmentContext,
  type DocumentAmendmentContext,
  evaluateVoteInput,
} from "./amendmentContext";
import {
  findCompetitors,
  lockAmendments,
  lockDocument,
  lockDocumentRow,
  lockParties,
} from "./amendmentLocks";
import {
  replaceAdmittedInForce,
  restoreDependents,
  settleTransactionalsOverInadmissible,
} from "./amendmentClosing";
import { numberAmendments } from "./amendmentNumbering";
import {
  acceptProposedTransactionals,
  autoAcceptFormal,
  incorporateOnAdmission,
} from "./amendmentPositions";

/**
 * Admission of amendments (part of amendments.ts, MAN-11): the Mesa's or
 * the assembly's decision, and the late ones an extended deadline (ENM-10)
 * puts on time.
 */

// Admission ------------------------------------------------------------------

/**
 * Refuses an admission decision that would skip the Secretaría
 * (admissionNeedsValidation): admitting an on-time amendment it has not
 * validated, or voting on one, since a failed vote to declare it
 * inadmissible would admit it.
 */
function assertValidatedForAdmission(
  rows: { status: string; late: boolean; validatedAt: Date | null }[],
  body: AdmissionBody,
): void {
  const byVote = body.method === "vote";
  if (
    rows.some((row) => admissionNeedsValidation(row, body.decision, byVote))
  ) {
    fail(
      409,
      body.decision === "admitted"
        ? "La Secretaría tiene que validar esta enmienda antes de admitirla"
        : "La Secretaría tiene que validar esta enmienda antes de votar si se admite",
    );
  }
}

/**
 * The Secretaría or the Mesa decides whether late amendments are treated,
 * or declares amendments inadmissible, by itself or by a vote (docs/api.md,
 * "Admission"). Admitting publishes them, and a formal one admitted is
 * answered by itself (autoAcceptFormal).
 */
export async function decideAmendmentAdmission(
  ctx: DocumentAmendmentContext,
  body: AdmissionBody,
  /**
   * The request comes from the session console that controls the
   * projection (controlsProjection): only then does a vote go on screen.
   */
  options: { controlsProjection?: boolean } = {},
): Promise<AmendmentAdmissionResult> {
  const { actor, document, now } = ctx;
  if (!canReviewAmendments(actor) && !canModerate(actor)) {
    fail(403, "No tienes permiso para decidir la admisión");
  }
  assertNotFinal(ctx);

  const rows = await db
    .select({
      id: amendments.id,
      status: amendments.status,
      admission: amendments.admission,
      late: amendments.late,
      validatedAt: amendments.validatedAt,
    })
    .from(amendments)
    .where(
      and(
        eq(amendments.documentId, document.id),
        inArray(amendments.id, body.amendmentIds),
      ),
    );
  if (rows.length !== body.amendmentIds.length)
    fail(404, "Enmienda no encontrada");

  if (!rows.every((row) => admissionEligible(row, body.decision))) {
    fail(
      409,
      body.decision === "admitted"
        ? "Alguna enmienda no está pendiente de admisión"
        : "Alguna enmienda ya está decidida",
    );
  }
  assertValidatedForAdmission(rows, body);
  const voted = body.method === "vote" ? body.vote : undefined;

  const result = await db.transaction(async (tx) => {
    // A vote is projected: assembly before document ("Row locks"). The
    // latest headcount is read under that lock: a headcount write waits.
    if (voted) await shareLockAssembly(tx, ctx.assembly.id);
    // The members present come from the Mesa's latest headcount unless typed.
    const based = voted
      ? await withHeadcount(tx, ctx.assembly.id, voted, ctx.settings)
      : null;
    const evaluated = based
      ? evaluateVoteInput(based.vote, ctx.settings)
      : null;
    const admission: AmendmentAdmissionResult["admission"] =
      !evaluated || evaluated.outcome.result === "approved"
        ? body.decision
        : body.decision === "admitted"
          ? "inadmissible"
          : "admitted";
    const { rule } = await lockDocument(tx, document.id, "share");
    // In id order, as an approval locks its lineage: the update below then
    // only touches rows this transaction already holds. The check above ran
    // before the lock, so a concurrent decision may have committed since.
    // Eligibility alone is not enough (both directions can be eligible, so
    // an opposite decision would be overturned): the locked rows must still
    // be exactly what the operator decided on. Declaring them inadmissible
    // closes the transactionals over them, locked in the same pass; readmitting
    // inadmissible ones brings back what that closed, so those and what they
    // group are locked too (restoreLockIds), then their acceptances.
    const readmitting =
      admission === "admitted"
        ? rows
            .filter((row) => row.status === "inadmissible")
            .map((row) => row.id)
        : [];
    const dependents =
      admission === "inadmissible"
        ? await findCompetitors(tx, document.id, null, body.amendmentIds)
        : await findCompetitors(tx, document.id, null, readmitting);
    // Admitted, a formal amendment is answered by itself, and under the
    // "incorporate" rule that acceptance closes the transactionals over it
    // (autoAcceptFormal): those are locked too, with their acceptances.
    const sourceMap =
      admission === "admitted" && dependents.sourceMap.size === 0
        ? await loadSourceMap(tx, document.id)
        : dependents.sourceMap;
    const overIds =
      admission === "admitted"
        ? transactionalsOverIds(sourceMap, body.amendmentIds)
        : [];
    // Under "incorporate", a transactional over them that a presenter of the
    // document presented gets her acceptance once no parent awaits the
    // assembly any more, which incorporates it (acceptProposedTransactionals):
    // admitted, or declared inadmissible and dropped from it while it goes
    // on with its other parents. Its parents and the transactionals over
    // those and over it are locked in the same pass.
    const proposedOver =
      rule !== "incorporate"
        ? []
        : admission === "admitted"
          ? overIds
          : dependents.ids;
    const proposedLocks = proposedAcceptanceLockIds(sourceMap, proposedOver);
    const requested = new Set(body.amendmentIds);
    const lockedAll = await lockAmendments(
      tx,
      document.id,
      unique([
        ...body.amendmentIds,
        ...(admission === "inadmissible" ? dependents.ids : []),
        ...restoreLockIds(sourceMap, readmitting),
        ...overIds,
        ...proposedLocks,
      ]),
    );
    const locked = lockedAll.filter((row) => requested.has(row.id));
    const restoreParties =
      overIds.length > 0 ? await lockParties(tx, overIds, "share") : [];
    const seen = new Map(rows.map((row) => [row.id, row]));
    if (
      locked.length !== body.amendmentIds.length ||
      !locked.every((row) => {
        const before = seen.get(row.id);
        return (
          before !== undefined &&
          before.status === row.status &&
          before.admission === row.admission &&
          admissionEligible(row, body.decision)
        );
      })
    ) {
      fail(
        409,
        "Las enmiendas han cambiado. Recarga la página",
        STALE_WRITE_DATA,
      );
    }
    assertValidatedForAdmission(locked, body);
    // Deciding on admission checks the amendment: one the Secretaría had not
    // validated yet (a late one) counts as validated from now on.
    const unvalidated = new Set(
      locked.filter((row) => row.validatedAt === null).map((row) => row.id),
    );
    // Admitting is a public act of the Mesa, like the transactional it
    // presents in session: an admitted amendment becomes visible to everyone,
    // so it can be debated and decided. The Mesa cannot publish otherwise.
    const unpublished =
      admission === "admitted"
        ? locked.filter((row) => row.publishedAt === null).map((row) => row.id)
        : [];
    const nowSql = sql`${now.toISOString()}::timestamptz`;
    const validation = {
      validatedAt: sql`coalesce(${amendments.validatedAt}, ${nowSql})`,
      validatedByUserId: sql`case when ${amendments.validatedAt} is null then ${actor.user.id} else ${amendments.validatedByUserId} end`,
    };
    const decisionId = cuid();
    let voteRow: VoteRow | undefined;
    if (evaluated && based) {
      [voteRow] = await tx
        .insert(votes)
        .values({
          assemblyId: ctx.assembly.id,
          subjectType: "decision",
          subjectId: decisionId,
          method: based.vote.method,
          ...voteCounts(based.vote),
          headcountId: based.headcountId,
          ballots: based.ballots ?? null,
          majority: evaluated.majority,
          result: evaluated.outcome.result,
          note: based.vote.note ?? null,
          recordedByUserId: actor.user.id,
        })
        .returning();
    }

    const [decision] = await tx
      .insert(decisions)
      .values({
        id: decisionId,
        assemblyId: ctx.assembly.id,
        kind: body.decision === "admitted" ? "admit_late" : "inadmission",
        method: body.method,
        voteId: voteRow?.id ?? null,
        subjectIds: body.amendmentIds,
        note: body.note ?? null,
        decidedByUserId: actor.user.id,
      })
      .returning();

    const updated =
      admission === "admitted"
        ? await tx
            .update(amendments)
            .set({
              ...validation,
              publishedAt: sql`coalesce(${amendments.publishedAt}, ${nowSql})`,
              admission: "admitted",
              status: "submitted",
              decidedAt: null,
              // Readmitted: the reason it was not admitted no longer holds.
              // A submitted one keeps the note the Mesa left on reopening it.
              outcomeNote: sql`case when ${amendments.status} = 'inadmissible' then null else ${amendments.outcomeNote} end`,
            })
            .where(
              and(
                inArray(amendments.id, body.amendmentIds),
                inArray(amendments.status, ["submitted", "inadmissible"]),
              ),
            )
            .returning({ id: amendments.id })
        : await tx
            .update(amendments)
            .set({
              ...validation,
              admission: "inadmissible",
              status: "inadmissible",
              // One already inadmissible (a failed vote to readmit it) keeps
              // the instant it was declared so: what that closed is dated
              // with it (sessionClosingSourceIds).
              decidedAt: sql`case when ${amendments.status} = 'inadmissible' then ${amendments.decidedAt} else ${nowSql} end`,
              // The reason, for its authors (user's decision of 2026-11-19);
              // one already inadmissible keeps the reason it was given then.
              outcomeNote: sql`case when ${amendments.status} = 'inadmissible' then ${amendments.outcomeNote} else ${body.note ?? null} end`,
            })
            .where(
              and(
                inArray(amendments.id, body.amendmentIds),
                // A failed vote to re-admit leaves inadmissible ones as they were.
                inArray(amendments.status, ["submitted", "inadmissible"]),
              ),
            )
            .returning({ id: amendments.id });
    if (updated.length !== body.amendmentIds.length) {
      fail(
        409,
        "Las enmiendas han cambiado. Recarga la página",
        STALE_WRITE_DATA,
      );
    }

    if (voteRow) {
      await recordEvent(tx, {
        assemblyId: ctx.assembly.id,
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
      assemblyId: ctx.assembly.id,
      documentId: document.id,
      entityType: "decision",
      entityId: decisionId,
      type: "decision_recorded",
      payload: {
        kind: decision!.kind,
        method: body.method,
        subjectIds: body.amendmentIds,
      },
      actor,
    });
    for (const id of body.amendmentIds) {
      await recordEvent(tx, {
        assemblyId: ctx.assembly.id,
        documentId: document.id,
        entityType: "amendment",
        entityId: id,
        type:
          admission === "admitted"
            ? "amendment_admitted"
            : "amendment_inadmissible",
        payload: {
          decisionId,
          method: body.method,
          ...(voteRow
            ? { voteId: voteRow.id, voteResult: voteRow.result }
            : {}),
          ...(unvalidated.has(id) ? { validated: true } : {}),
          // The reason it is not admitted, for the email and the news; one
          // already inadmissible (a failed vote to readmit it) keeps its own.
          ...(admission === "inadmissible" &&
          body.note &&
          seen.get(id)?.status !== "inadmissible"
            ? { note: body.note }
            : {}),
        },
        actor,
      });
    }
    // Numbered on presentation; one presented before that rule is numbered now (numberAmendments).
    await numberAmendments(tx, document.id, unpublished);
    for (const id of unpublished) {
      await recordEvent(tx, {
        assemblyId: ctx.assembly.id,
        documentId: document.id,
        entityType: "amendment",
        entityId: id,
        type: "amendment_published",
        payload: { decisionId },
        actor,
      });
    }
    if (admission === "inadmissible") {
      // Not admitted, it leaves the transactionals over it: they go on with
      // their other parents, or lapse with none left (user's decision of
      // 2026-11-19).
      const kept = await settleTransactionalsOverInadmissible(
        tx,
        ctx,
        dependents,
        lockedAll,
        locked
          .filter((row) => row.status === "submitted")
          .map((row) => ({ id: row.id, code: row.code })),
      );
      // One that goes on may wait for no admission any more: a presenter
      // that presented it accepts it now (acceptProposedTransactionals),
      // read without the parents it lost and with the parties it kept.
      if (proposedLocks.length > 0 && kept.length > 0) {
        await acceptProposedTransactionals(tx, ctx, {
          ids: kept,
          lockedIds: lockedAll.map((row) => row.id),
          sourceMap: await loadSourceMap(tx, document.id),
          parties: await lockParties(tx, kept, "share"),
          rule,
          voted: false,
        });
      }
    }
    if (readmitting.length > 0) {
      // Admitted again: what declaring it inadmissible closed comes back.
      await restoreDependents(
        tx,
        ctx,
        sourceMap,
        lockedAll,
        restoreParties,
        locked.filter((row) => row.status === "inadmissible"),
        { admission: "admitted" },
      );
    }
    if (admission === "admitted") {
      // Late parents of a transactional already in force are replaced by it
      // now, before anything else could decide them on their own.
      await replaceAdmittedInForce(
        tx,
        ctx,
        sourceMap,
        lockedAll,
        restoreParties,
        locked.filter((row) => row.status === "submitted"),
      );
      // A formal one nobody answered yet is answered by itself, and under
      // "incorporate" the accepted ones go into the text now.
      await autoAcceptFormal(tx, ctx, {
        ids: body.amendmentIds,
        lockedIds: lockedAll.map((row) => row.id),
        sourceMap,
        parties: restoreParties,
        rule,
        voted: false,
      });
      await incorporateOnAdmission(tx, ctx, {
        ids: body.amendmentIds,
        lockedIds: lockedAll.map((row) => row.id),
        sourceMap,
        rule,
        voted: false,
      });
      if (proposedLocks.length > 0) {
        await acceptProposedTransactionals(tx, ctx, {
          ids: overIds,
          lockedIds: lockedAll.map((row) => row.id),
          sourceMap,
          parties: restoreParties,
          rule,
          voted: false,
        });
      }
    }
    // On screen only from the console that controls the projection
    // (user's decision of 2026-11-19): one recorded from Validación or the
    // amendment's page leaves it where it is.
    if (voteRow && options.controlsProjection) {
      await pointLiveVote(tx, {
        assemblyId: ctx.assembly.id,
        voteId: voteRow.id,
        actor,
      });
    }

    return { decision: decision!, voteRow, admission };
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
    admission: result.admission,
    amendmentIds: body.amendmentIds,
  };
}

// An extended deadline (ENM-10) ------------------------------------------------

/**
 * Puts back on time the late amendments of a document whose amendment
 * deadline was just extended (user's decision of 2026-12-11; ENM-10): later
 * or removed (deadlineExtended), its own or the assembly's
 * `amendments_close` it falls back to. Each one still undecided whose first
 * presentation comes before the new deadline (lateClearedByExtension) stops
 * being late:
 * - one the Secretaría has not validated yet, or a draft it sent back for a
 *   correction, only that: validating it admits it as any on-time one;
 * - one validated and waiting for the assembly's decision
 *   (awaitsAssemblyDecision) is admitted too, as validating it on time would
 *   have done (admissionOnValidation): no `decisions` row, its publication
 *   stays as it was, and what an admission brings follows (a transactional
 *   in force over it replaces it, a formal one is answered by itself, an
 *   acceptance on record incorporates it under "incorporate"; as in
 *   decideAmendmentAdmission).
 * One already admitted, declared not admitted or decided otherwise keeps
 * `late`; nothing changes once the final vote is recorded, nor when the
 * deadline is shortened. Each records amendment_late_cleared (`closesAt`,
 * `previousClosesAt`, `admitted` when it was admitted); only an admitted
 * one tells its authors, by email (presenter_validated, as the Mesa's
 * admission) and in «Avisos» (NEWS_OUTCOME_TYPES).
 * Runs in the transaction that moves the deadline, after writing it
 * (lateOnExtension.ts): updateDocument, which holds the document NO KEY
 * UPDATE, or PUT .../calendar, which holds the assembly. Locks the document
 * FOR SHARE, then in one ordered pass the amendments, the transactionals
 * over them and what accepting those locks, then their acceptances ("Row
 * locks"). `previous` is the deadline before: the assembly's milestones
 * then and, when it changed, the document's own `amendmentsCloseAt` then.
 * Returns the ids put back on time.
 */
export async function clearLateOnExtension(
  tx: Tx,
  input: {
    actor: Actor;
    assembly: AssemblyRow;
    documentId: string;
    milestones: Milestones;
    previous: { milestones: Milestones; amendmentsCloseAt?: Date | null };
    now: Date;
  },
): Promise<string[]> {
  const { actor, assembly, documentId, now } = input;
  const lockedDocument = await lockDocumentRow(tx, documentId, "share");
  if (documentVoted(lockedDocument)) return [];
  const row = await tx.query.documents.findFirst({
    where: eq(documents.id, documentId),
  });
  if (!row) return [];
  const window = amendmentWindow(row, input.milestones);
  const previousClosesAt = amendmentWindow(
    {
      amendmentsOpenAt: row.amendmentsOpenAt,
      amendmentsCloseAt:
        input.previous.amendmentsCloseAt === undefined
          ? row.amendmentsCloseAt
          : input.previous.amendmentsCloseAt,
    },
    input.previous.milestones,
  ).closesAt;
  if (!deadlineExtended(previousClosesAt, window.closesAt)) return [];

  const candidates = await tx
    .select({
      id: amendments.id,
      status: amendments.status,
      admission: amendments.admission,
      late: amendments.late,
      decidedAt: amendments.decidedAt,
      submittedAt: amendments.submittedAt,
    })
    .from(amendments)
    .where(
      and(
        eq(amendments.documentId, documentId),
        eq(amendments.late, true),
        or(eq(amendments.status, "submitted"), eq(amendments.status, "draft")),
      ),
    );
  if (candidates.length === 0) return [];
  // The first presentation fixed `late` (submissionLate): its earliest
  // amendment_submitted, or the stored one.
  const presented = await tx
    .select({ id: events.entityId, at: events.createdAt })
    .from(events)
    .where(
      and(
        eq(events.entityType, "amendment"),
        eq(events.type, "amendment_submitted"),
        inArray(
          events.entityId,
          candidates.map((candidate) => candidate.id),
        ),
      ),
    );
  const firstPresented = new Map<string, Date>();
  for (const candidate of candidates) {
    if (candidate.submittedAt)
      firstPresented.set(candidate.id, candidate.submittedAt);
  }
  for (const event of presented) {
    const seen = firstPresented.get(event.id);
    if (!seen || event.at < seen) firstPresented.set(event.id, event.at);
  }
  const clears = (candidate: (typeof candidates)[number]) =>
    lateClearedByExtension(
      candidate,
      firstPresented.get(candidate.id) ?? null,
      window.closesAt,
    );
  const ids = candidates.filter(clears).map((candidate) => candidate.id);
  if (ids.length === 0) return [];

  const rule = lockedDocument.acceptedAmendments;
  const sourceMap = await loadSourceMap(tx, documentId);
  // Only validated ones can be a transactional's parents (isPendingLateSource).
  const overIds = transactionalsOverIds(sourceMap, ids);
  const proposedLocks =
    rule === "incorporate" ? proposedAcceptanceLockIds(sourceMap, overIds) : [];
  const lockedAll = await lockAmendments(
    tx,
    documentId,
    unique([...ids, ...overIds, ...proposedLocks]),
  );
  const parties =
    overIds.length > 0 ? await lockParties(tx, overIds, "share") : [];
  // Read again under the lock: a decision may have committed meanwhile.
  const requested = new Set(ids);
  const locked = lockedAll.filter(
    (lockedRow) =>
      requested.has(lockedRow.id) &&
      lateClearedByExtension(
        lockedRow,
        firstPresented.get(lockedRow.id) ?? null,
        window.closesAt,
      ),
  );
  if (locked.length === 0) return [];
  const admitted = locked.filter(
    (lockedRow) =>
      lockedRow.status === "submitted" && lockedRow.validatedAt !== null,
  );
  const admittedIds = new Set(admitted.map((lockedRow) => lockedRow.id));
  const onlyLate = locked
    .map((lockedRow) => lockedRow.id)
    .filter((id) => !admittedIds.has(id));
  if (onlyLate.length > 0) {
    await tx
      .update(amendments)
      .set({ late: false })
      .where(inArray(amendments.id, onlyLate));
  }
  if (admitted.length > 0) {
    await tx
      .update(amendments)
      .set({ late: false, admission: "admitted" })
      .where(inArray(amendments.id, [...admittedIds]));
  }
  for (const lockedRow of locked) {
    await recordEvent(tx, {
      assemblyId: assembly.id,
      documentId,
      entityType: "amendment",
      entityId: lockedRow.id,
      type: "amendment_late_cleared",
      payload: {
        closesAt: iso(window.closesAt),
        previousClosesAt: iso(previousClosesAt),
        ...(admittedIds.has(lockedRow.id) ? { admitted: true } : {}),
      },
      actor,
    });
  }
  if (admitted.length === 0) return locked.map((lockedRow) => lockedRow.id);

  // Admitted: what an admission brings (decideAmendmentAdmission).
  const document = {
    ...row,
    coProponentMemberIds:
      (await loadCoProponentIds(tx, [documentId])).get(documentId) ?? [],
  };
  const ctx = buildDocumentAmendmentContext(
    actor,
    assembly,
    document,
    input.milestones,
    await loadAnswersOnValidation(tx, document),
    now,
  );
  const lockedIds = lockedAll.map((lockedRow) => lockedRow.id);
  const admittedList = [...admittedIds];
  await replaceAdmittedInForce(
    tx,
    ctx,
    sourceMap,
    lockedAll,
    parties,
    admitted,
  );
  await autoAcceptFormal(tx, ctx, {
    ids: admittedList,
    lockedIds,
    sourceMap,
    parties,
    rule,
    voted: false,
  });
  await incorporateOnAdmission(tx, ctx, {
    ids: admittedList,
    lockedIds,
    sourceMap,
    rule,
    voted: false,
  });
  if (proposedLocks.length > 0) {
    await acceptProposedTransactionals(tx, ctx, {
      ids: overIds,
      lockedIds,
      sourceMap,
      parties,
      rule,
      voted: false,
    });
  }
  return locked.map((lockedRow) => lockedRow.id);
}
