import { fail } from "../core/http";
import { isError } from "h3";
import { and, eq, inArray, ne, or } from "drizzle-orm";
import { db } from "../../db";
import type { Tx } from "../../db/types";
import { amendmentRelations, amendments, votes } from "../../db/schema";
import { amendmentVoteMajority } from "../../../shared/constants/domain";
import {
  AMENDMENT_ADMISSION_PENDING_REASON,
  AMENDMENT_AWAITS_AUTHORS_REASON,
  AMENDMENT_DECIDED_REASON,
  AMENDMENT_NOT_PUBLISHED_REASON,
  AMENDMENT_NOT_VALIDATED_REASON,
  AMENDMENT_SOURCES_ADMISSION_REASON,
  isErrorReason,
} from "../../../shared/constants/errorReasons";
import type {
  AmendmentOutcomeDto,
  ApprovalWarnings,
  BulkAssentBody,
  BulkAssentDto,
  BulkLapseBody,
  BulkLapseDto,
  BulkOutcomeFailure,
  OutcomeBody,
} from "../../../shared/types/api";
import type { AmendmentOp } from "../../../shared/types/content";
import { AMENDMENT_REOPENABLE_STATUSES } from "../../../shared/utils/amendmentStateRules";
import {
  buildOptimisticLockCondition,
  STALE_WRITE_DATA,
} from "../optimisticLock";
import { canModerate, canRecordResults } from "./actor";
import { clearLiveVote, pointLiveVote, shareLockAssembly } from "./documents";
import {
  holdLiveNotices,
  recordEvent,
  sendLiveNotices,
  type LiveMessage,
} from "./events";
import { logError } from "../core/logger";
import { assertSessionOpen } from "./sessionOpen";
import { toVoteDto, type VoteRow } from "./votes";
import { withHeadcount } from "./headcounts";
import {
  TRANSACTIONAL_REOPEN_MESSAGES,
  authorsApproval,
  transactionalReopenBlocker,
} from "./reviewState";
import { restoreLockIds, transactionalsOverIds } from "./transactionalClosure";
import {
  type AmendmentOutcomeResult,
  AWAITS_ADMISSION_MESSAGE,
  AWAITS_AUTHORS_MESSAGE,
  computeApprovalWarnings,
  replacesSourcesNow,
  sourcesAwaitAdmission,
  transactedSourceIds,
  unique,
  voteCounts,
} from "./amendmentRules";
import {
  type AmendmentContext,
  assertNotFinal,
  type DocumentAmendmentContext,
  findAmendments,
  isAmendmentAuthor,
  isVisible,
  loadAmendment,
  evaluateVoteInput,
} from "./amendmentContext";
import {
  findCompetitors,
  lockAmendments,
  lockDocument,
  lockedCompetitors,
  lockParties,
} from "./amendmentLocks";
import {
  closeDependents,
  replaceSources,
  restoreDependents,
} from "./amendmentClosing";
import { amendmentDto, amendmentDtos } from "./amendmentDtos";
import { autoAcceptFormal, incorporateOnAdmission } from "./amendmentPositions";
import {
  alternativesVoteSiblings,
  assertNotOnScreenAsAlternatives,
  lockOpenSession,
} from "./amendmentVotes";

/**
 * The outcome of an amendment (part of amendments.ts, MAN-11): one at a
 * time, or in bulk (assent, lapse).
 */

// Outcome --------------------------------------------------------------------

async function approvalWarnings(
  tx: Tx,
  documentId: string,
  target: { id: string; ops: AmendmentOp[] },
): Promise<ApprovalWarnings> {
  const approved = await tx
    .select({ id: amendments.id, ops: amendments.ops })
    .from(amendments)
    .where(
      and(
        eq(amendments.documentId, documentId),
        eq(amendments.status, "approved"),
        ne(amendments.id, target.id),
      ),
    );
  const links = await tx
    .select({
      fromId: amendmentRelations.fromId,
      toId: amendmentRelations.toId,
    })
    .from(amendmentRelations)
    .where(
      and(
        eq(amendmentRelations.kind, "incompatible"),
        or(
          eq(amendmentRelations.fromId, target.id),
          eq(amendmentRelations.toId, target.id),
        ),
      ),
    );
  const linkedIds = unique(
    links.map((link) => (link.fromId === target.id ? link.toId : link.fromId)),
  );
  const live =
    linkedIds.length > 0
      ? await tx
          .select({ id: amendments.id })
          .from(amendments)
          .where(
            and(
              inArray(amendments.id, linkedIds),
              inArray(amendments.status, ["submitted", "approved"]),
            ),
          )
      : [];
  return computeApprovalWarnings(
    target,
    approved,
    live.map((row) => row.id),
  );
}

/**
 * A bloc approved by assent in one request (POST .../amendments/assent;
 * user's decision of 2026-11-20): each amendment goes through the single
 * approval (applyAmendmentOutcome, its own transaction, checks and events)
 * in the order given, one after another, and the live notices of the whole
 * bloc go out together at the end (applyBulkOutcome), so the room's clients
 * refetch once for the whole bloc instead of once per amendment, as the
 * console's request after request made them do. One that cannot be
 * approved (decided meanwhile, changed since it was seen, hidden or of
 * another document) is left with the reason and the rest go on; anything
 * but a client error stops it.
 */
export async function applyBulkAssent(
  ctx: DocumentAmendmentContext,
  body: BulkAssentBody,
): Promise<BulkAssentDto> {
  if (!canRecordResults(ctx.actor)) {
    fail(403, "No tienes permiso para realizar esta acción");
  }
  assertSessionOpen(ctx.assembly.status);
  // Alternatives on screen are decided by a vote between them, never by
  // assent: approving them all would approve both options.
  await assertNotOnScreenAsAlternatives(
    ctx.assembly.id,
    body.items.map((item) => item.id),
  );
  return applyBulkOutcome(ctx, body, (item) => ({
    action: "approve",
    method: "assent",
    updatedAt: item.updatedAt,
  }));
}

/**
 * Several amendments marked as lapsed in one request (POST
 * .../amendments/lapse, BulkLapseBody): the lapse offer after a decision,
 * with the amendments the Mesa ticked. Each goes through the single lapse
 * (applyAmendmentOutcome: its own transaction, optimistic lock, checks,
 * event and the transactionals it closes, and `replacedSourceIds` for a
 * transactional in force), and the live notices go out together at the
 * end, as in a bloc approved by assent. One that cannot lapse is left with
 * the reason and the rest go on.
 */
export async function applyBulkLapse(
  ctx: DocumentAmendmentContext,
  body: BulkLapseBody,
): Promise<BulkLapseDto> {
  if (!canRecordResults(ctx.actor)) {
    fail(403, "No tienes permiso para realizar esta acción");
  }
  assertSessionOpen(ctx.assembly.status);
  return applyBulkOutcome(ctx, body, (item) => ({
    action: "lapse",
    updatedAt: item.updatedAt,
  }));
}

/**
 * The loop of a bulk outcome (applyBulkAssent, applyBulkLapse): each
 * amendment in the order given, in its own transaction, with the live
 * notices held back (holdLiveNotices) and sent in one go once the loop
 * ends, also when an error stops it, so what committed is never left
 * unannounced. The notices of an amendment whose outcome failed are
 * dropped: nothing of it committed (recordAmendmentOutcome does no work
 * after its transaction). The amendments come back mapped in one pass
 * once all are decided, each with what its own outcome returned.
 */
async function applyBulkOutcome(
  ctx: DocumentAmendmentContext,
  body: BulkAssentBody,
  outcomeOf: (item: BulkAssentBody["items"][number]) => OutcomeBody,
): Promise<BulkAssentDto> {
  const decided: ({ id: string } & Omit<AmendmentOutcomeDto, "amendment">)[] =
    [];
  const failed: BulkAssentDto["failed"] = [];
  const notices: LiveMessage[] = [];
  try {
    for (const item of body.items) {
      const amendment = await loadAmendment(db, item.id);
      if (
        !amendment ||
        amendment.documentId !== ctx.document.id ||
        !isVisible(ctx, amendment)
      ) {
        failed.push({
          id: item.id,
          status: 404,
          reason: null,
          messageKey: null,
        });
        continue;
      }
      const held: LiveMessage[] = [];
      try {
        const recorded = await holdLiveNotices(held, () =>
          recordAmendmentOutcome(
            {
              ...ctx,
              amendment,
              isAuthor: isAmendmentAuthor(ctx.actor, amendment),
            },
            outcomeOf(item),
          ),
        );
        notices.push(...held);
        decided.push({ id: amendment.id, ...recorded });
      } catch (error) {
        if (!isError(error) || error.statusCode >= 500) throw error;
        failed.push(bulkFailure(item.id, error));
      }
    }
  } finally {
    try {
      await sendLiveNotices(db, notices);
    } catch (error) {
      // The changes are committed: the clients see them with the next
      // live event, or their poll while the stream is down.
      logError("amendments.bulkOutcome.notify", error);
    }
  }
  const dtos = await amendmentDtos(
    ctx,
    decided.map((entry) => entry.id),
  );
  return {
    results: decided.flatMap((entry) => {
      const amendment = dtos.get(entry.id);
      return amendment
        ? [{ amendment, vote: entry.vote, warnings: entry.warnings }]
        : [];
    }),
    failed,
  };
}

/**
 * One amendment a bulk outcome left out, as its refusal said why: the
 * status and the catalog's `reason` or the `messageKey`, which the console
 * words in its own language (never a Spanish diagnostic).
 */
function bulkFailure(
  id: string,
  error: { statusCode: number; data?: unknown },
): BulkOutcomeFailure {
  const data =
    error.data && typeof error.data === "object"
      ? (error.data as Record<string, unknown>)
      : {};
  return {
    id,
    status: error.statusCode,
    reason: isErrorReason(data.reason) ? data.reason : null,
    messageKey:
      typeof data.messageKey === "string" && data.messageKey.length > 0
        ? data.messageKey
        : null,
  };
}

export async function applyAmendmentOutcome(
  ctx: AmendmentContext,
  body: OutcomeBody,
  /**
   * The request comes from the session console that controls the
   * projection (controlsProjection): only then does a vote go on screen.
   */
  options: { controlsProjection?: boolean } = {},
): Promise<AmendmentOutcomeResult> {
  const recorded = await recordAmendmentOutcome(ctx, body, options);
  return {
    amendment: await amendmentDto(ctx, ctx.amendment.id),
    ...recorded,
  };
}

/**
 * The 409 of settling an undecided amendment that is not in the debate yet
 * (`admission` other than "admitted"), with the reason that says who acts
 * first: the Secretaría, which has not validated it
 * (AMENDMENT_NOT_VALIDATED_REASON), or the assembly, which has not decided
 * whether a late one is treated (AMENDMENT_ADMISSION_PENDING_REASON).
 */
function failNotAdmitted(amendment: { validatedAt: Date | null }): never {
  if (amendment.validatedAt === null) {
    fail(409, "La Secretaría aún no ha validado esta enmienda", {
      reason: AMENDMENT_NOT_VALIDATED_REASON,
    });
  }
  fail(
    409,
    "Esta enmienda llegó fuera de plazo y la asamblea todavía no ha decidido si se trata",
    { reason: AMENDMENT_ADMISSION_PENDING_REASON },
  );
}

/**
 * The outcome itself (applyAmendmentOutcome without the amendment's DTO):
 * its checks and its transaction, and nothing after the commit, so a
 * failure means nothing of it committed (applyBulkOutcome relies on it).
 */
async function recordAmendmentOutcome(
  ctx: AmendmentContext,
  body: OutcomeBody,
  options: { controlsProjection?: boolean } = {},
): Promise<Omit<AmendmentOutcomeResult, "amendment">> {
  const { actor, amendment, document, now } = ctx;
  if (!canRecordResults(actor)) {
    fail(403, "No tienes permiso para realizar esta acción");
  }
  assertNotFinal(ctx);
  // The Mesa decides in the room: only while the session is open. Reopening
  // a decision recorded by mistake corrects the record and may wait. This
  // is the quick answer; each transaction checks again under the
  // assembly's lock (lockOpenSession), which a suspension waits for.
  if (body.action !== "reopen") assertSessionOpen(ctx.assembly.status);
  // A vote goes on screen only from the console that controls the
  // projection, unless it says otherwise: one recorded from the control
  // sheet or another console leaves the projection where it is (user's
  // decisions of 2026-11-19).
  const projectVote =
    body.action === "vote" &&
    body.project !== false &&
    canModerate(actor) &&
    options.controlsProjection === true;
  const lock = buildOptimisticLockCondition(
    amendments.updatedAt,
    body.updatedAt,
  );
  const transactional = amendment.kind === "transactional";
  const sourceIds = transactional
    ? amendment.sources.map((source) => source.sourceId)
    : [];
  const base = {
    assemblyId: ctx.assembly.id,
    documentId: document.id,
    entityType: "amendment" as const,
    actor,
  };

  if (body.action === "approve" || body.action === "vote") {
    // Sent back to its authors for a correction, it is a draft again: not
    // decided, and the Secretaría acts first (it validates it again).
    if (amendment.status === "draft") failNotAdmitted(amendment);
    if (amendment.status !== "submitted")
      fail(409, "La enmienda ya está decidida", {
        reason: AMENDMENT_DECIDED_REASON,
      });
    // Not in the debate yet: as for a withdrawal or a lapse, the reason
    // says who has to act first (the Secretaría, or the assembly on a late
    // one).
    if (amendment.admission !== "admitted") failNotAdmitted(amendment);
    // Delegates cannot debate what they cannot read. Publication is never
    // undone, so this check holds without re-reading the row.
    if (!amendment.publishedAt) {
      fail(
        409,
        "La Secretaría tiene que publicar la enmienda antes de decidirla",
        { reason: AMENDMENT_NOT_PUBLISHED_REASON },
      );
    }
    if (body.action === "approve") {
      await assertNotOnScreenAsAlternatives(ctx.assembly.id, [amendment.id]);
    }
    const result = await db.transaction(async (tx) => {
      // The session is still open under the assembly's lock (a vote is
      // also projected): assembly before document ("Row locks").
      await lockOpenSession(tx, ctx.assembly.id);
      // The members present come from the Mesa's latest headcount unless
      // typed, read under that lock: a headcount write waits.
      const based =
        body.action === "vote"
          ? await withHeadcount(tx, ctx.assembly.id, body.vote, ctx.settings)
          : null;
      // Absolute in a reform of the Estatutos or a regulation (RRI art. 65.5).
      const evaluated = based
        ? evaluateVoteInput(
            based.vote,
            ctx.settings,
            amendmentVoteMajority(document.kind),
          )
        : null;
      const approved =
        body.action === "approve" || evaluated?.outcome.result === "approved";
      // The projection takes the agenda item from the locked row: the share
      // lock holds off a move, but one may have committed since the resolve.
      const { agendaItemId } = await lockDocument(tx, document.id, "share");
      // The amendment and what a transactional replaces (with the other
      // transactionals over that or over the amendment itself, which the
      // decision closes), in one ordered pass.
      const competitors = await findCompetitors(tx, document.id, amendment.id, [
        amendment.id,
        ...sourceIds,
      ]);
      const locked = await lockAmendments(tx, document.id, [
        amendment.id,
        ...sourceIds,
        ...competitors.ids,
      ]);
      // A transactional is debated once it replaced what it groups: its
      // main authors accepted it (the Mesa's own wait for them in the room).
      if (transactional) {
        const parties = await lockParties(tx, [amendment.id], "share");
        if (
          authorsApproval({ kind: "transactional", acceptances: parties }) !==
          "accepted"
        ) {
          fail(409, AWAITS_AUTHORS_MESSAGE, {
            reason: AMENDMENT_AWAITS_AUTHORS_REASON,
          });
        }
        if (
          sourcesAwaitAdmission(
            locked.filter((row) => sourceIds.includes(row.id)),
          )
        ) {
          fail(409, AWAITS_ADMISSION_MESSAGE, {
            reason: AMENDMENT_SOURCES_ADMISSION_REASON,
          });
        }
      }

      let voteRow: VoteRow | undefined;
      if (based && evaluated) {
        [voteRow] = await tx
          .insert(votes)
          .values({
            assemblyId: ctx.assembly.id,
            subjectType: "amendment",
            subjectId: amendment.id,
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

      const updated = await tx
        .update(amendments)
        .set({
          status: approved ? "approved" : "rejected",
          approvalMethod: approved
            ? body.action === "approve"
              ? body.method
              : "vote"
            : null,
          outcomeVoteId: voteRow?.id ?? null,
          outcomeNote:
            body.action === "approve"
              ? (body.note ?? null)
              : (body.vote.note ?? null),
          decidedAt: now,
        })
        .where(
          and(
            eq(amendments.id, amendment.id),
            eq(amendments.status, "submitted"),
            eq(amendments.admission, "admitted"),
            lock,
          ),
        )
        .returning({ id: amendments.id });
      if (updated.length === 0)
        fail(
          409,
          "La enmienda ha cambiado. Recarga la página",
          STALE_WRITE_DATA,
        );

      if (voteRow) {
        await recordEvent(tx, {
          ...base,
          entityType: "vote",
          entityId: voteRow.id,
          type: "vote_recorded",
          payload: {
            subjectType: "amendment",
            subjectId: amendment.id,
            result: voteRow.result,
          },
        });
      }
      await recordEvent(tx, {
        ...base,
        entityId: amendment.id,
        type: approved ? "amendment_approved" : "amendment_rejected",
        payload: {
          method: approved
            ? body.action === "approve"
              ? body.method
              : "vote"
            : "vote",
          ...(voteRow
            ? {
                voteId: voteRow.id,
                inFavor: voteRow.inFavor,
                against: voteRow.against,
                abstentions: voteRow.abstentions,
                blank: voteRow.blank,
                invalid: voteRow.invalid,
                notCast: voteRow.notCast,
              }
            : {}),
        },
      });

      // Its sources were replaced when it took over. One presented under
      // the earlier rule replaced them only on approval: do it now, so a
      // source and its transactional never both end up approved.
      if (approved && sourceIds.length > 0) {
        await replaceSources(tx, {
          assemblyId: ctx.assembly.id,
          documentId: document.id,
          actor,
          now,
          transactional: { id: amendment.id, code: amendment.code },
          sources: locked.filter((row) => sourceIds.includes(row.id)),
          competitors: lockedCompetitors(competitors, locked),
          allowTransacted: true,
        });
      }
      await closeDependents(tx, ctx, competitors, locked, [
        {
          id: amendment.id,
          code: amendment.code,
          status: approved ? "approved" : "rejected",
        },
      ]);

      const warnings = approved
        ? await approvalWarnings(tx, document.id, amendment)
        : null;
      const projected =
        voteRow !== undefined &&
        projectVote &&
        (await pointLiveVote(tx, {
          assemblyId: ctx.assembly.id,
          voteId: voteRow.id,
          actor,
          subject: {
            documentId: document.id,
            agendaItemId,
            amendmentId: amendment.id,
          },
        }));
      return { voteRow, warnings, projected };
    });

    return {
      vote: result.voteRow ? toVoteDto(result.voteRow) : null,
      warnings: result.warnings,
      projected: result.projected,
    };
  }

  if (body.action === "withdraw" || body.action === "lapse") {
    if (amendment.status === "draft") failNotAdmitted(amendment);
    if (amendment.status !== "submitted")
      fail(409, "La enmienda ya está decidida", {
        reason: AMENDMENT_DECIDED_REASON,
      });
    // The Mesa settles only what is in the debate: validated by the
    // Secretaría and, if late, admitted by the assembly. An author can still
    // withdraw their own amendment through POST .../withdraw.
    if (amendment.admission !== "admitted") failNotAdmitted(amendment);
    const status = body.action === "withdraw" ? "withdrawn" : "lapsed";
    await db.transaction(async (tx) => {
      // The session is still open: assembly before document ("Row locks").
      await lockOpenSession(tx, ctx.assembly.id);
      await lockDocument(tx, document.id, "share");
      // The amendment and the transactionals over it, in one ordered pass:
      // settling it closes them.
      const dependents = await findCompetitors(tx, document.id, amendment.id, [
        amendment.id,
      ]);
      // Its own sources too, to tell which of them it replaced.
      const locked = await lockAmendments(
        tx,
        document.id,
        unique([amendment.id, ...dependents.ids, ...sourceIds]),
      );
      // A transactional in force keeps what it replaced `transacted`: its
      // withdrawal or its lapse is news for their authors, never an email
      // (replacesSourcesNow, transactedSourceIds; news.ts,
      // isReplacingClosure). The bulk lapse comes through here too.
      let replacedSourceIds: string[] = [];
      if (transactional) {
        const row = locked.find((entry) => entry.id === amendment.id);
        const parties = await lockParties(tx, [amendment.id], "share");
        if (
          row !== undefined &&
          replacesSourcesNow(amendment.kind, row.validatedAt, parties)
        ) {
          replacedSourceIds = transactedSourceIds(sourceIds, locked);
        }
      }
      const updated = await tx
        .update(amendments)
        .set({ status, decidedAt: now, outcomeNote: body.note ?? null })
        .where(
          and(
            eq(amendments.id, amendment.id),
            eq(amendments.status, "submitted"),
            eq(amendments.admission, "admitted"),
            lock,
          ),
        )
        .returning({ id: amendments.id });
      if (updated.length === 0)
        fail(
          409,
          "La enmienda ha cambiado. Recarga la página",
          STALE_WRITE_DATA,
        );
      await recordEvent(tx, {
        ...base,
        entityId: amendment.id,
        type:
          body.action === "withdraw"
            ? "amendment_withdrawn"
            : "amendment_lapsed",
        payload: {
          by: "moderator",
          ...(replacedSourceIds.length > 0
            ? { replacedSources: true, replacedSourceIds }
            : {}),
        },
      });
      await closeDependents(tx, ctx, dependents, locked, [
        { id: amendment.id, code: amendment.code, status },
      ]);
    });
    return { vote: null, warnings: null, projected: false };
  }

  // reopen
  const reopenable = AMENDMENT_REOPENABLE_STATUSES;
  if (!reopenable.includes(amendment.status)) {
    fail(409, "Esta enmienda no se puede reabrir");
  }
  // Decided in a vote between alternatives, it is reopened with every
  // amendment that vote decided: reopening one voids the vote (user's
  // decision of 2026-11-20). The console asks first, and says which.
  const alternatives = await alternativesVoteSiblings(
    document.id,
    amendment.outcomeVoteId,
  );
  if (alternatives && body.wholeVote !== true) {
    fail(
      409,
      "Se decidió en una votación de varias enmiendas: reabrirla anula la votación y reabre todas sus enmiendas",
      {
        messageKey: "amendment.reopenAlternatives.required",
        amendmentIds: alternatives.amendmentIds,
      },
    );
  }
  const reopenIds = alternatives?.amendmentIds ?? [amendment.id];
  const siblings = alternatives
    ? await findAmendments(
        db,
        and(
          eq(amendments.documentId, document.id),
          inArray(amendments.id, reopenIds),
        ),
      )
    : [amendment];
  const sourcesById = new Map(
    siblings.map((row) => [
      row.id,
      row.kind === "transactional"
        ? row.sources.map((source) => source.sourceId)
        : [],
    ]),
  );
  await db.transaction(async (tx) => {
    // The projection may stop showing the voided vote, which is only known
    // under the amendment lock: assembly before document ("Row locks").
    await shareLockAssembly(tx, ctx.assembly.id);
    const { rule } = await lockDocument(tx, document.id, "share");
    // The row also tells which vote this reopening voids. A transactional
    // keeps what it replaced: its sources stay transacted. One that never
    // replaced them needs them still open, and one a main author rejected
    // stays closed (transactionalReopenBlocker). With them, the
    // transactionals its settling closed and what those group: they come
    // back (restoreDependents).
    const dependents = await findCompetitors(tx, document.id, null, reopenIds);
    const locked = await lockAmendments(
      tx,
      document.id,
      unique([
        ...reopenIds,
        ...[...sourcesById.values()].flat(),
        ...restoreLockIds(dependents.sourceMap, reopenIds),
      ]),
    );
    const currents = reopenIds.map((id) => {
      const row = locked.find((item) => item.id === id);
      // Every amendment of the vote must still be decided by it.
      if (
        !row ||
        !reopenable.includes(row.status) ||
        (alternatives && row.outcomeVoteId !== alternatives.voteId)
      ) {
        fail(
          409,
          "La enmienda ha cambiado. Recarga la página",
          STALE_WRITE_DATA,
        );
      }
      return row;
    });
    const current = currents.find((row) => row.id === amendment.id)!;
    const transactionalIds = siblings
      .filter((row) => row.kind === "transactional")
      .map((row) => row.id);
    const partyIds = unique([
      ...transactionalIds,
      ...transactionalsOverIds(dependents.sourceMap, reopenIds),
    ]);
    const parties =
      partyIds.length > 0 ? await lockParties(tx, partyIds, "share") : [];
    for (const id of transactionalIds) {
      const row = currents.find((item) => item.id === id)!;
      const sources = sourcesById.get(id) ?? [];
      const blocker = transactionalReopenBlocker({
        kind: "transactional",
        validatedAt: row.validatedAt,
        authorsApproval: authorsApproval({
          kind: "transactional",
          acceptances: parties.filter((party) => party.amendmentId === id),
        }),
        sources: locked.filter((item) => sources.includes(item.id)),
      });
      if (blocker) fail(409, TRANSACTIONAL_REOPEN_MESSAGES[blocker]);
    }
    const reopened = {
      status: "submitted" as const,
      approvalMethod: null,
      outcomeVoteId: null,
      outcomeNote: body.note ?? null,
      decidedAt: null,
    };
    const updated = await tx
      .update(amendments)
      .set(reopened)
      .where(
        and(
          eq(amendments.id, amendment.id),
          inArray(amendments.status, reopenable),
          lock,
        ),
      )
      .returning({ id: amendments.id });
    if (updated.length === 0)
      fail(409, "La enmienda ha cambiado. Recarga la página", STALE_WRITE_DATA);
    const others = reopenIds.filter((id) => id !== amendment.id);
    if (others.length > 0 && alternatives) {
      const rest = await tx
        .update(amendments)
        .set(reopened)
        .where(
          and(
            inArray(amendments.id, others),
            inArray(amendments.status, reopenable),
            eq(amendments.outcomeVoteId, alternatives.voteId),
          ),
        )
        .returning({ id: amendments.id });
      if (rest.length !== others.length)
        fail(
          409,
          "La enmienda ha cambiado. Recarga la página",
          STALE_WRITE_DATA,
        );
    }
    for (const row of currents) {
      await recordEvent(tx, {
        ...base,
        entityId: row.id,
        type: "amendment_reopened",
        payload: {
          previousStatus: row.status,
          ...(row.outcomeVoteId ? { voidedVoteId: row.outcomeVoteId } : {}),
          ...(alternatives ? { alternatives: true } : {}),
        },
      });
    }
    await restoreDependents(
      tx,
      ctx,
      dependents.sourceMap,
      locked,
      parties,
      currents,
    );
    // Undecided again and still unanswered: a formal one is answered by
    // itself (the transactionals over it are in restoreLockIds).
    await autoAcceptFormal(tx, ctx, {
      ids: reopenIds,
      lockedIds: locked.map((row) => row.id),
      sourceMap: dependents.sourceMap,
      parties,
      rule,
      voted: false,
    });
    // Undecided again with its presenter's acceptance kept (given after
    // the assembly approved it, answerableAfterDecision, or under the
    // "vote" rule before the document moved to "incorporate"): under
    // "incorporate" an acceptance never leaves it undecided, so it is
    // incorporated again, as when accepted (positionEffect). Same locks as
    // autoAcceptFormal above; a transactional is left as it is.
    await incorporateOnAdmission(tx, ctx, {
      ids: reopenIds,
      lockedIds: locked.map((row) => row.id),
      sourceMap: dependents.sourceMap,
      rule,
      voted: false,
    });

    await clearLiveVote(tx, {
      assemblyId: ctx.assembly.id,
      voteId: current.outcomeVoteId,
      actor,
    });
  });
  return { vote: null, warnings: null, projected: false };
}
