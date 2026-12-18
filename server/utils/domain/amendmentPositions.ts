import { fail } from "../core/http";
import { and, asc, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { db } from "../../db";
import type { Executor, Tx } from "../../db/types";
import { amendmentPositions, amendments, events } from "../../db/schema";
import type {
  AcceptedAmendmentRule,
  ProponentPosition,
} from "../../../shared/constants/domain";
import type { AmendmentDto, PositionBody } from "../../../shared/types/api";
import { isStale, STALE_WRITE_DATA } from "../optimisticLock";
import { canModerate } from "./actor";
import { recordEvent } from "./events";
import {
  POSITION_BLOCKER_MESSAGES,
  authorsApproval,
  positionBlocker,
  positionEffect,
  proposingPresenterOf,
  shouldAcceptProposedTransactional,
  shouldAutoAcceptPosition,
} from "./reviewState";
import {
  competingTransactionalIds,
  restoreLockIds,
  transactionalsOverIds,
} from "./transactionalClosure";
import {
  AWAITS_ADMISSION_MESSAGE,
  readMeta,
  sourcesAwaitAdmission,
  unique,
} from "./amendmentRules";
import {
  type AmendmentContext,
  assertNotFinal,
  type DocumentAmendmentContext,
} from "./amendmentContext";
import {
  type Competitors,
  findCompetitors,
  lockAmendments,
  lockDocument,
  type LockedAmendment,
  lockedCompetitors,
  lockParties,
  rereadLocked,
} from "./amendmentLocks";
import {
  closeDependents,
  replaceSources,
  restoreDependents,
} from "./amendmentClosing";
import { amendmentDto } from "./amendmentDtos";

/**
 * The main author's position on an amendment and what it incorporates
 * (part of amendments.ts, MAN-11), including the automatic acceptances on
 * admission and validation.
 */

// Position -------------------------------------------------------------------

/**
 * Who gave an answer (position_changed's `by`): the main presenter, the Mesa
 * on its behalf, or nobody ("auto": the acceptance a formal amendment gets
 * by itself, autoAcceptFormal, and its undoing when it stops being formal).
 */
type PositionBy = "proponent" | "moderator" | "auto";

/**
 * The stored answers of these amendments, locked for the change in id
 * order, after their amendment rows ("Row locks"). Missing rows read as
 * absent.
 */
export async function lockPositions(
  tx: Tx,
  amendmentIds: string[],
): Promise<Map<string, { position: ProponentPosition; updatedAt: Date }>> {
  if (amendmentIds.length === 0) return new Map();
  const rows = await tx
    .select({
      amendmentId: amendmentPositions.amendmentId,
      position: amendmentPositions.position,
      updatedAt: amendmentPositions.updatedAt,
    })
    .from(amendmentPositions)
    .where(inArray(amendmentPositions.amendmentId, amendmentIds))
    .orderBy(asc(amendmentPositions.amendmentId))
    .for("no key update");
  return new Map(rows.map(({ amendmentId, ...row }) => [amendmentId, row]));
}

/**
 * Records the main presenter's answer and what it does under the document's
 * rule (positionEffect): under "incorporate" accepting approves an
 * undecided amendment (approval method "proponent"), with what a
 * transactional replaces and the pending transactionals over it closed, and
 * moving an amendment approved that way away from "accept" reopens it, with
 * what its incorporation closed brought back. The one path for an answer,
 * given by hand (setAmendmentPosition) or by itself (autoAcceptFormal,
 * reclassifyAmendment): the caller checked it may be given
 * (positionBlocker) and holds the document lock, the rows of `locked` (the
 * amendment, what a transactional groups, the transactionals over the
 * amendment and restoreLockIds, in one ordered pass), the acceptances of
 * those transactionals (`parties`) and the position row. `current` is the
 * amendment's row as it is now.
 */
export async function recordPosition(
  tx: Tx,
  ctx: DocumentAmendmentContext,
  input: {
    current: LockedAmendment;
    rule: AcceptedAmendmentRule;
    position: ProponentPosition;
    comment: string | null;
    by: PositionBy;
    sourceIds: string[];
    competitors: Competitors;
    locked: LockedAmendment[];
    parties: Awaited<ReturnType<typeof lockParties>>;
    /**
     * The answer a presenter gave by presenting the transactional itself
     * (acceptProposedTransactionals): whose it is and the account that
     * presented it, recorded with `reason: "proposed"`.
     */
    proposed?: { memberId: string; userId: string | null };
  },
): Promise<void> {
  const { actor, document } = ctx;
  const { current, proposed } = input;
  const auto = input.by === "auto";
  const effect = positionEffect(current, input.position, input.rule);
  // Whose answer it is: the presenter that presented a transactional, or
  // the presenter the actor acts for (the main presenter or a
  // co-presenter), else the main presenter, for whom the Mesa records it
  // or the automatic answer is given.
  const answeredFor = proposed
    ? proposed.memberId
    : input.by === "proponent" && actor.memberId
      ? actor.memberId
      : document.proponentMemberId;
  const values = {
    position: input.position,
    comment: input.comment,
    // The automatic answer keeps who made the amendment answerable (the
    // Secretaría or the Mesa); `by: "auto"` says nobody chose it. One
    // given by presenting the transactional is that presenter's account.
    decidedByUserId: proposed ? proposed.userId : actor.user.id,
    updatedAt: new Date(),
  };
  await tx
    .insert(amendmentPositions)
    .values({ amendmentId: current.id, ...values })
    .onConflictDoUpdate({
      target: amendmentPositions.amendmentId,
      set: values,
    });
  const base = {
    assemblyId: ctx.assembly.id,
    documentId: document.id,
    entityType: "amendment" as const,
    entityId: current.id,
    actor,
  };
  await recordEvent(tx, {
    ...base,
    type: "position_changed",
    payload: {
      position: input.position,
      by: input.by,
      // Whose answer it is (`answeredFor`): the news of the other
      // presenters and of the authors name it, unless it is automatic.
      memberId: answeredFor,
      // Given by presenting the transactional, not by a click.
      ...(proposed ? { reason: "proposed" } : {}),
    },
  });

  if (effect === "approve") {
    await incorporateAcceptance(tx, ctx, {
      current,
      auto,
      proposed: Boolean(proposed),
      memberId: answeredFor,
      sourceIds: input.sourceIds,
      competitors: input.competitors,
      locked: input.locked,
    });
  } else if (effect === "reopen") {
    const updated = await tx
      .update(amendments)
      .set({
        status: "submitted",
        approvalMethod: null,
        outcomeNote: null,
        decidedAt: null,
      })
      .where(
        and(
          eq(amendments.id, current.id),
          eq(amendments.status, "approved"),
          eq(amendments.approvalMethod, "proponent"),
        ),
      )
      .returning({ id: amendments.id });
    if (updated.length === 0)
      fail(409, "La enmienda ha cambiado. Recarga la página", STALE_WRITE_DATA);
    await recordEvent(tx, {
      ...base,
      type: "amendment_reopened",
      payload: {
        previousStatus: "approved",
        reason: "position_changed",
        // The presenter whose new answer took it out (newsByMemberId).
        memberId: answeredFor,
        ...(auto ? { by: "auto" } : {}),
      },
    });
    // What its incorporation closed comes back.
    await restoreDependents(
      tx,
      ctx,
      input.competitors.sourceMap,
      input.locked,
      input.parties,
      [current],
    );
  } else if (effect === "reject") {
    // A formal amendment its main presenter rejects is not debated by
    // default (user's decision of 2026-11-20): rejected at once, with no
    // vote (rejectedByAnswer), also when its acceptance had incorporated
    // it, and what waited on it closed (what its incorporation closed
    // stays closed). The Mesa may reopen it to debate and vote it.
    const updated = await tx
      .update(amendments)
      .set({
        status: "rejected",
        approvalMethod: null,
        outcomeVoteId: null,
        outcomeNote: null,
        decidedAt: ctx.now,
      })
      .where(
        and(
          eq(amendments.id, current.id),
          eq(amendments.admission, "admitted"),
          or(
            eq(amendments.status, "submitted"),
            and(
              eq(amendments.status, "approved"),
              eq(amendments.approvalMethod, "proponent"),
            ),
          ),
        ),
      )
      .returning({ id: amendments.id });
    if (updated.length === 0)
      fail(409, "La enmienda ha cambiado. Recarga la página", STALE_WRITE_DATA);
    await recordEvent(tx, {
      ...base,
      type: "amendment_rejected",
      payload: {
        method: "proponent",
        byPosition: true,
        reason: "formal_rejected",
        memberId: answeredFor,
      },
    });
    await closeDependents(tx, ctx, input.competitors, input.locked, [
      { id: current.id, code: current.code, status: "rejected" },
    ]);
  } else if (effect === "reopen_rejected") {
    // Another answer to a formal amendment its rejection closed: it is
    // undecided again, with what that closed brought back; accepted under
    // "incorporate", it is incorporated as any acceptance.
    const updated = await tx
      .update(amendments)
      .set({ status: "submitted", outcomeNote: null, decidedAt: null })
      .where(
        and(
          eq(amendments.id, current.id),
          eq(amendments.status, "rejected"),
          eq(amendments.kind, "formal"),
          isNull(amendments.outcomeVoteId),
        ),
      )
      .returning({ id: amendments.id });
    if (updated.length === 0)
      fail(409, "La enmienda ha cambiado. Recarga la página", STALE_WRITE_DATA);
    await recordEvent(tx, {
      ...base,
      type: "amendment_reopened",
      payload: {
        previousStatus: "rejected",
        reason: "position_changed",
        memberId: answeredFor,
      },
    });
    await restoreDependents(
      tx,
      ctx,
      input.competitors.sourceMap,
      input.locked,
      input.parties,
      [current],
    );
    await incorporateOnAdmission(tx, ctx, {
      ids: [current.id],
      lockedIds: input.locked.map((row) => row.id),
      sourceMap: input.competitors.sourceMap,
      rule: input.rule,
      voted: false,
    });
  }
}

/**
 * Approves an undecided, admitted amendment its main presenter accepted
 * under the "incorporate" rule (approval method "proponent"), with what a
 * transactional replaces and the pending transactionals over it closed:
 * the "approve" of positionEffect, from recordPosition or, for a late one
 * accepted before the assembly admitted it, from incorporateOnAdmission.
 * The caller holds the locks recordPosition names.
 */
async function incorporateAcceptance(
  tx: Tx,
  ctx: DocumentAmendmentContext,
  input: {
    current: LockedAmendment;
    /** The acceptance was the automatic one of a formal amendment. */
    auto: boolean;
    /** The acceptance was given by presenting the transactional. */
    proposed?: boolean;
    /** The presenter whose acceptance it is (position_changed's memberId). */
    memberId: string | null;
    sourceIds: string[];
    competitors: Competitors;
    locked: LockedAmendment[];
  },
): Promise<void> {
  const { actor, document, now } = ctx;
  const { current } = input;
  const updated = await tx
    .update(amendments)
    .set({
      status: "approved",
      approvalMethod: "proponent",
      outcomeVoteId: null,
      outcomeNote: null,
      decidedAt: now,
    })
    .where(
      and(
        eq(amendments.id, current.id),
        eq(amendments.status, "submitted"),
        eq(amendments.admission, "admitted"),
      ),
    )
    .returning({ id: amendments.id });
  if (updated.length === 0)
    fail(409, "La enmienda ha cambiado. Recarga la página", STALE_WRITE_DATA);
  await recordEvent(tx, {
    assemblyId: ctx.assembly.id,
    documentId: document.id,
    entityType: "amendment",
    entityId: current.id,
    actor,
    type: "amendment_approved",
    // A presenter's acceptance incorporated it, also when the Mesa
    // recorded it (the news credit that presenter). The automatic one says
    // why (`reason: "formal"`) and credits nobody.
    payload: {
      method: "proponent",
      byPosition: true,
      memberId: input.memberId,
      ...(input.auto ? { reason: "formal" } : {}),
      ...(input.proposed ? { reason: "proposed" } : {}),
    },
  });
  if (input.sourceIds.length > 0) {
    await replaceSources(tx, {
      assemblyId: ctx.assembly.id,
      documentId: document.id,
      actor,
      now,
      transactional: { id: current.id, code: current.code },
      sources: input.locked.filter((row) => input.sourceIds.includes(row.id)),
      competitors: lockedCompetitors(input.competitors, input.locked),
      allowTransacted: true,
    });
  }
  await closeDependents(tx, ctx, input.competitors, input.locked, [
    { id: current.id, code: current.code, status: "approved" },
  ]);
}

/**
 * Under the "incorporate" rule (always for a formal one, amendmentRule),
 * approves the amendments among `ids` that
 * have just become undecided and admitted with their main presenter's
 * acceptance already on record: the late ones the assembly has just
 * admitted (user's decision of 2026-11-17: a late one is answered once
 * validated, and the acceptance waits for the admission to incorporate it)
 * and one the Mesa has just reopened that keeps its acceptance. Never a
 * transactional. Same locks as autoAcceptFormal, which runs before it; the
 * position rows it locks are read here again.
 */
export async function incorporateOnAdmission(
  tx: Tx,
  ctx: DocumentAmendmentContext,
  input: {
    ids: string[];
    lockedIds: string[];
    sourceMap: Map<string, string[]>;
    rule: AcceptedAmendmentRule;
    voted: boolean;
  },
): Promise<void> {
  if (input.voted || input.ids.length === 0) return;
  const documentId = ctx.document.id;
  const lockedIds = unique([...input.ids, ...input.lockedIds]);
  // Under "vote" only the formal ones follow "incorporate" (amendmentRule).
  const ids = (
    input.rule === "incorporate"
      ? [...input.ids]
      : (await rereadLocked(tx, documentId, input.ids))
          .filter((row) => row.kind === "formal")
          .map((row) => row.id)
  ).sort();
  if (ids.length === 0) return;
  const positions = await lockPositions(tx, ids);
  for (const id of ids) {
    if (positions.get(id)?.position !== "accept") continue;
    // Again for each one: an earlier approval may have closed
    // transactionals over the next.
    const locked = await rereadLocked(tx, documentId, lockedIds);
    const current = locked.find((row) => row.id === id);
    if (
      !current ||
      current.kind === "transactional" ||
      positionEffect(current, "accept", input.rule) !== "approve"
    ) {
      continue;
    }
    await incorporateAcceptance(tx, ctx, {
      current,
      ...(await latestPositionAnswer(tx, id, ctx.document.proponentMemberId)),
      sourceIds: [],
      competitors: {
        sourceMap: input.sourceMap,
        ids: transactionalsOverIds(input.sourceMap, [id]),
      },
      locked,
    });
  }
}

/**
 * Accepts by itself, as if its main presenter had, every formal amendment
 * among `ids` that has just become answerable with no answer yet
 * (shouldAutoAcceptPosition; docs/api.md, "The main presenter's answer"): the
 * position_changed says `by: "auto"`, and under the "incorporate" rule it
 * is approved at once like any acceptance (recordPosition). Runs at the
 * end of the transaction that made it answerable (a validation that
 * publishes, a publication, an admission, the Mesa's reopening), after
 * that path's own writes. The caller holds the document lock (`voted` and
 * `rule` read under it) and, in its one ordered pass, the rows of `ids`,
 * of the transactionals over them and of restoreLockIds (`lockedIds`),
 * then the acceptances of those transactionals (`parties`). The position
 * rows are locked here, last. Every row is read again first: the locked
 * snapshot predates the path's own changes.
 */
export async function autoAcceptFormal(
  tx: Tx,
  ctx: DocumentAmendmentContext,
  input: {
    ids: string[];
    lockedIds: string[];
    sourceMap: Map<string, string[]>;
    parties: Awaited<ReturnType<typeof lockParties>>;
    rule: AcceptedAmendmentRule;
    voted: boolean;
  },
): Promise<void> {
  if (input.voted || input.ids.length === 0) return;
  const documentId = ctx.document.id;
  const lockedIds = unique([...input.ids, ...input.lockedIds]);
  const formalIds = (await rereadLocked(tx, documentId, input.ids))
    .filter((row) => row.kind === "formal")
    .map((row) => row.id)
    .sort();
  if (formalIds.length === 0) return;
  const positions = await lockPositions(tx, formalIds);
  for (const id of formalIds) {
    // Again for each one: an earlier acceptance may have closed
    // transactionals over the next.
    const locked = await rereadLocked(tx, documentId, lockedIds);
    const current = locked.find((row) => row.id === id);
    if (
      !current ||
      !shouldAutoAcceptPosition(
        { ...current, presenterSeesValidated: ctx.presenterSeesValidated },
        positions.get(id)?.position ?? null,
        input.rule,
      )
    ) {
      continue;
    }
    await recordPosition(tx, ctx, {
      current,
      rule: input.rule,
      position: "accept",
      comment: null,
      by: "auto",
      sourceIds: [],
      competitors: {
        sourceMap: input.sourceMap,
        ids: transactionalsOverIds(input.sourceMap, [id]),
      },
      locked,
      parties: input.parties,
    });
  }
}

/**
 * Records, for each transactional among `ids` that a presenter of the
 * document presented itself, that presenter's acceptance the moment it
 * becomes answerable with no answer ever given (user's decision of
 * 2026-11-21; shouldAcceptProposedTransactional): presenting it was her
 * answer. The position_changed is hers (`by: "proponent"`, `memberId` the
 * presenter, the account that presented it as decidedByUserId) with
 * `reason: "proposed"`, and under "incorporate" it is incorporated like any
 * acceptance (recordPosition), never while a parent awaits the assembly's
 * admission. A transactional presented by an author of what it combines
 * keeps waiting for the presenter's answer, as before.
 * Runs at the end of the transaction that made it answerable, after
 * autoAcceptFormal. The caller holds the document lock (`voted` and `rule`
 * read under it) and, in its one ordered pass, the rows of `ids`, of the
 * amendments they group and of the other transactionals over those and
 * over them (`lockedIds`), then the acceptances of `ids` (`parties`). A
 * transactional whose parents are not all among them is left for the
 * presenter. The position rows are locked here, last.
 */
export async function acceptProposedTransactionals(
  tx: Tx,
  ctx: DocumentAmendmentContext,
  input: {
    ids: string[];
    lockedIds: string[];
    sourceMap: Map<string, string[]>;
    parties: Awaited<ReturnType<typeof lockParties>>;
    rule: AcceptedAmendmentRule;
    voted: boolean;
  },
): Promise<void> {
  if (input.voted || input.ids.length === 0) return;
  const { document } = ctx;
  const presenterIds = [
    document.proponentMemberId,
    ...document.coProponentMemberIds,
  ];
  const rows = await tx
    .select({
      id: amendments.id,
      kind: amendments.kind,
      meta: amendments.meta,
      submittedByUserId: amendments.submittedByUserId,
    })
    .from(amendments)
    .where(
      and(
        eq(amendments.documentId, document.id),
        inArray(amendments.id, input.ids),
        eq(amendments.kind, "transactional"),
      ),
    );
  const proposedBy = new Map<
    string,
    { memberId: string; userId: string | null }
  >();
  for (const row of rows) {
    const memberId = proposingPresenterOf({
      kind: row.kind,
      proposerMemberId: readMeta(row).proposerMemberId,
      presenterIds,
    });
    if (memberId) {
      proposedBy.set(row.id, { memberId, userId: row.submittedByUserId });
    }
  }
  if (proposedBy.size === 0) return;
  const ids = [...proposedBy.keys()].sort();
  const lockedIds = unique([...ids, ...input.lockedIds]);
  const positions = await lockPositions(tx, ids);
  for (const id of ids) {
    // Again for each one: an earlier acceptance may have closed or
    // replaced what the next one groups.
    const locked = await rereadLocked(tx, document.id, lockedIds);
    const current = locked.find((row) => row.id === id);
    const sourceIds = input.sourceMap.get(id) ?? [];
    const sources = locked.filter((row) => sourceIds.includes(row.id));
    if (!current || sources.length !== sourceIds.length) continue;
    const accepted = shouldAcceptProposedTransactional(
      {
        ...current,
        presenterSeesValidated: ctx.presenterSeesValidated,
        authorsApproval: authorsApproval({
          kind: "transactional",
          acceptances: input.parties.filter(
            (party) => party.amendmentId === id,
          ),
        }),
      },
      {
        proposingPresenterId: proposedBy.get(id)!.memberId,
        position: positions.get(id)?.position ?? null,
        answeredBefore: (await latestPositionPayload(tx, id)) !== undefined,
        sourcesAwaitAdmission: sourcesAwaitAdmission(sources),
      },
      input.rule,
    );
    if (!accepted) continue;
    await recordPosition(tx, ctx, {
      current,
      rule: input.rule,
      position: "accept",
      comment: null,
      by: "proponent",
      sourceIds,
      competitors: {
        sourceMap: input.sourceMap,
        ids: competingTransactionalIds(input.sourceMap, id, [id, ...sourceIds]),
      },
      locked,
      parties: input.parties,
      proposed: proposedBy.get(id)!,
    });
  }
}

/** The payload of the latest position_changed of an amendment, if any. */
async function latestPositionPayload(
  tx: Executor,
  amendmentId: string,
): Promise<Record<string, unknown> | undefined> {
  const [row] = await tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.entityType, "amendment"),
        eq(events.entityId, amendmentId),
        eq(events.type, "position_changed"),
      ),
    )
    .orderBy(desc(events.createdAt), desc(events.id))
    .limit(1);
  return row?.payload as Record<string, unknown> | undefined;
}

/**
 * The `by` of the latest position_changed of an amendment ("proponent",
 * "moderator", "auto"), or undefined when it has none.
 */
export async function latestPositionBy(
  tx: Executor,
  amendmentId: string,
): Promise<unknown> {
  return (await latestPositionPayload(tx, amendmentId))?.by;
}

/**
 * Who gave the stored acceptance of an amendment, for its incorporation
 * once the assembly admits it: automatic or not, and the presenter it was
 * given for (the main presenter for answers recorded before it was named).
 */
async function latestPositionAnswer(
  tx: Executor,
  amendmentId: string,
  mainPresenterId: string | null,
): Promise<{ auto: boolean; memberId: string | null }> {
  const payload = await latestPositionPayload(tx, amendmentId);
  const memberId = payload?.memberId;
  return {
    auto: payload?.by === "auto",
    memberId: typeof memberId === "string" ? memberId : mainPresenterId,
  };
}

/**
 * The presenters' answer to an amendment, given by the main presenter or a
 * co-presenter (or by the Mesa, for them):
 * only once it is validated, published and, if late, admitted, and for a
 * transactional once its main authors accepted it (positionBlocker).
 * `positionUpdatedAt` is the optimistic lock on the stored answer. Under the
 * document's "incorporate" rule accepting approves the amendment at once
 * (approval method "proponent"), which closes the pending transactionals
 * over it, and moving away from "accept" reopens it (positionEffect,
 * recordPosition); after the final vote nothing changes. One the assembly
 * already approved (by a vote, by assent or as a formal one) can still be
 * answered until then (answerableAfterDecision, user's decision of
 * 2026-11-19): only the answer and its position_changed are recorded, the
 * approval stays. The automatic acceptance of a formal amendment changes
 * here like any other answer.
 */
export async function setAmendmentPosition(
  ctx: AmendmentContext,
  body: PositionBody,
): Promise<AmendmentDto> {
  const { actor, amendment, document } = ctx;
  if (!ctx.isPresenter && !canModerate(actor)) {
    fail(
      403,
      "Solo quienes presentan el documento o la Mesa pueden responder a las enmiendas",
    );
  }
  assertNotFinal(ctx);
  const blocker = positionBlocker(
    {
      ...amendment,
      authorsApproval: authorsApproval(amendment),
      presenterSeesValidated: ctx.presenterSeesValidated,
    },
    ctx.rule,
  );
  if (blocker) fail(409, POSITION_BLOCKER_MESSAGES[blocker]);
  const sourceIds =
    amendment.kind === "transactional"
      ? amendment.sources.map((source) => source.sourceId)
      : [];

  await db.transaction(async (tx) => {
    await lockDocument(tx, document.id, "share");
    // The amendment (and what a transactional replaces, with the other
    // transactionals over that or over the amendment itself, which its
    // incorporation closes and taking it out again brings back, with what
    // those group) in one ordered pass, then the parties and its answer:
    // the checks above, again under lock.
    const competitors = await findCompetitors(tx, document.id, amendment.id, [
      amendment.id,
      ...sourceIds,
    ]);
    const locked = await lockAmendments(
      tx,
      document.id,
      unique([
        amendment.id,
        ...sourceIds,
        ...competitors.ids,
        ...restoreLockIds(competitors.sourceMap, [amendment.id]),
      ]),
    );
    const current = locked.find((row) => row.id === amendment.id);
    if (!current) fail(404, "Enmienda no encontrada");
    const partyIds = unique([
      ...(amendment.kind === "transactional" ? [amendment.id] : []),
      ...transactionalsOverIds(competitors.sourceMap, [amendment.id]),
    ]);
    const parties =
      partyIds.length > 0 ? await lockParties(tx, partyIds, "share") : [];
    const fields = {
      ...current,
      presenterSeesValidated: ctx.presenterSeesValidated,
      authorsApproval: authorsApproval({
        kind: amendment.kind,
        acceptances: parties.filter(
          (party) => party.amendmentId === amendment.id,
        ),
      }),
    };
    const lockedBlocker = positionBlocker(fields, ctx.rule);
    if (lockedBlocker) fail(409, POSITION_BLOCKER_MESSAGES[lockedBlocker]);
    // Accepted under `incorporate`, a transactional is approved at once: not
    // while a parent still waits for the assembly's admission.
    if (
      amendment.kind === "transactional" &&
      ctx.rule === "incorporate" &&
      body.position === "accept" &&
      sourcesAwaitAdmission(locked.filter((row) => sourceIds.includes(row.id)))
    ) {
      fail(409, AWAITS_ADMISSION_MESSAGE);
    }

    const stored = (await lockPositions(tx, [amendment.id])).get(amendment.id);
    // The answer seen when the form opened: null means none was seen, so
    // an answer recorded meanwhile is stale too. Left out, nothing is
    // checked: the field is optional in PositionBody.
    if (
      body.positionUpdatedAt !== undefined &&
      isStale(stored?.updatedAt ?? null, body.positionUpdatedAt)
    ) {
      fail(
        409,
        "Alguien ha respondido a esta enmienda mientras tanto. Recarga la página para ver su respuesta",
        STALE_WRITE_DATA,
      );
    }

    await recordPosition(tx, ctx, {
      current,
      rule: ctx.rule,
      position: body.position,
      comment: body.comment ?? null,
      by: ctx.isPresenter ? "proponent" : "moderator",
      sourceIds,
      competitors,
      locked,
      parties,
    });
  });

  return amendmentDto(ctx, amendment.id);
}
