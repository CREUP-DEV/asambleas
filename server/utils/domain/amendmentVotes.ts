import { fail } from "../core/http";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "../../db";
import type { Executor, Tx } from "../../db/types";
import {
  amendmentRelations,
  amendments,
  decisions,
  liveState,
  votes,
} from "../../db/schema";
import { cuid } from "../../db/schema/common";
import type {
  DecisionKind,
  AmendmentStatus,
} from "../../../shared/constants/domain";
import { amendmentVoteMajority } from "../../../shared/constants/domain";
import {
  AMENDMENTS_AWAIT_AUTHORS_REASON,
  AMENDMENTS_DECIDED_REASON,
  AMENDMENTS_NOT_ADMITTED_REASON,
  AMENDMENTS_NOT_PUBLISHED_REASON,
  AMENDMENTS_SOURCES_ADMISSION_REASON,
  VOTE_TIE_REASON,
} from "../../../shared/constants/errorReasons";
import type {
  AlternativesVoteBody,
  AlternativesVoteDto,
  BlocVoteBody,
  BlocVoteDto,
  ApprovalWarnings,
  VoteInput,
} from "../../../shared/types/api";
import type { AmendmentOp } from "../../../shared/types/content";
import { computeAlternativesOutcome } from "../../../shared/utils/alternativesVote";
import { alternativesSplitConflict } from "../../../shared/utils/alternativesSplit";
import {
  buildOptimisticLockCondition,
  STALE_WRITE_DATA,
} from "../optimisticLock";
import { canModerate, canRecordResults } from "./actor";
import { pointLiveVote, shareLockAssembly } from "./documents";
import { recordEvent } from "./events";
import { assertSessionOpen } from "./sessionOpen";
import { toVoteDto } from "./votes";
import { resolveRollCallBallots, withHeadcount } from "./headcounts";
import { authorsApproval } from "./reviewState";
import {
  AWAITS_ADMISSION_MESSAGE,
  AWAITS_AUTHORS_MESSAGE,
  computeApprovalWarnings,
  sourcesAwaitAdmission,
  unique,
  voteCounts,
} from "./amendmentRules";
import {
  assertNotFinal,
  type DocumentAmendmentContext,
  findAmendments,
  isVisible,
  type LoadedAmendment,
  evaluateVoteInput,
} from "./amendmentContext";
import {
  type Competitors,
  findCompetitors,
  lockAmendments,
  lockDocument,
  lockedCompetitors,
  lockParties,
} from "./amendmentLocks";
import { closeDependents, replaceSources } from "./amendmentClosing";
import { amendmentDtos } from "./amendmentDtos";

/**
 * Votes on several amendments at once (part of amendments.ts, MAN-11):
 * between alternatives and on a bloc, with the session guards the outcome
 * of a single amendment shares.
 */

/**
 * Share-locks the assembly and refuses unless its session is open. The
 * status read under this lock holds until the transaction ends: a status
 * change (suspending or closing the session) waits for it, so no decision
 * lands after a suspension. Assembly before document ("Row locks").
 */
export async function lockOpenSession(
  tx: Tx,
  assemblyId: string,
): Promise<void> {
  const locked = await shareLockAssembly(tx, assemblyId);
  assertSessionOpen(locked?.status);
}

// Votes between alternatives ------------------------------------------------

/**
 * What a vote between alternatives checks under the assembly's share lock,
 * which it takes (assembly before document, "Row locks"): the session is
 * still open, and the split recorded is the one on screen
 * (alternativesSplitConflict). live_state is read without its own lock: the
 * assembly's already holds off PUT .../live-state, and pointLiveVote locks
 * it later in the same order as every other path.
 */
export async function assertAlternativesUnderLock(
  tx: Tx,
  input: { assemblyId: string; documentId: string; options: string[][] },
): Promise<void> {
  await lockOpenSession(tx, input.assemblyId);
  const [live] = await tx
    .select({
      documentId: liveState.documentId,
      options: liveState.amendmentBlocOptions,
    })
    .from(liveState)
    .where(eq(liveState.assemblyId, input.assemblyId));
  if (
    live?.documentId === input.documentId &&
    alternativesSplitConflict(live.options, input.options)
  ) {
    fail(
      409,
      "El reparto no coincide con las opciones en pantalla: la sala vota lo que ve",
      { messageKey: "session.alternatives.errors.splitChanged" },
    );
  }
}

/**
 * 409 when any of these amendments is on screen as an alternative of a
 * vote between alternatives: those are decided by that vote, never alone.
 */
export async function assertNotOnScreenAsAlternatives(
  assemblyId: string,
  ids: readonly string[],
): Promise<void> {
  const [live] = await db
    .select({ options: liveState.amendmentBlocOptions })
    .from(liveState)
    .where(eq(liveState.assemblyId, assemblyId));
  const onScreen = new Set((live?.options ?? []).flat());
  if (ids.some((id) => onScreen.has(id))) {
    fail(
      409,
      "Está en pantalla como alternativa de una votación: se decide votando entre las opciones",
      { messageKey: "session.alternatives.errors.onScreen" },
    );
  }
}

/**
 * The amendments a vote on several decided, when `voteId` is one (a vote
 * between alternatives, with options, or on a bloc): every amendment of
 * the document still pointing at it. Null for any other vote, or none.
 */
export async function alternativesVoteSiblings(
  documentId: string,
  voteId: string | null,
): Promise<{ voteId: string; amendmentIds: string[] } | null> {
  if (!voteId) return null;
  const [vote] = await db
    .select({ options: votes.options, bloc: votes.blocAmendmentIds })
    .from(votes)
    .where(eq(votes.id, voteId));
  if (!vote?.options && !vote?.bloc) return null;
  const rows = await db
    .select({ id: amendments.id })
    .from(amendments)
    .where(
      and(
        eq(amendments.documentId, documentId),
        eq(amendments.outcomeVoteId, voteId),
      ),
    )
    .orderBy(asc(amendments.id));
  return { voteId, amendmentIds: rows.map((row) => row.id) };
}

/**
 * An amendment a vote between alternatives left undecided (no winner, the
 * Mesa chose "no_effect"): still open and admitted, unchanged since the
 * console saw it (`seenAt`), and its updated_at moved on, else 409 like a
 * decision. Without it the same vote sent twice recorded twice.
 */
export async function touchVotedWithoutEffect(
  tx: Executor,
  id: string,
  seenAt: string,
  amendment: { code: string | null },
): Promise<void> {
  const touched = await tx
    .update(amendments)
    .set({ updatedAt: sql`now()` })
    .where(
      and(
        eq(amendments.id, id),
        eq(amendments.status, "submitted"),
        eq(amendments.admission, "admitted"),
        buildOptimisticLockCondition(amendments.updatedAt, seenAt),
      ),
    )
    .returning({ id: amendments.id });
  if (touched.length === 0) {
    fail(
      409,
      `${amendment.code ?? "Una enmienda"} ha cambiado. Recarga la página`,
      STALE_WRITE_DATA,
    );
  }
}

/**
 * A vote between alternatives (POST .../amendments/alternatives; user's
 * decisions of 2026-11-20): the room chooses between sets of amendments of
 * the document or abstains, in one vote recorded once (subject "decision",
 * decision kind "alternatives"). The option with most votes wins and, where
 * the document's amendments need an absolute majority (RRI art. 65.5),
 * reaches it: its amendments are approved and the others' rejected, all
 * pointing at that vote. When none wins the Mesa chose already
 * (`tieResolution`, else 409 `vote_tie`): every amendment rejected, or
 * none changed. Everything happens in one transaction: one amendment that
 * cannot be decided (decided meanwhile, changed since it was seen, not
 * admitted or public, a transactional still waiting for its parties)
 * refuses the whole vote, and so does a split of the options other than
 * the one on screen (assertAlternativesUnderLock), or a session no longer
 * open. Each decided amendment closes the transactionals
 * over it, and an approved transactional replaces its sources, as a single
 * vote does.
 */
export async function decideAlternatives(
  ctx: DocumentAmendmentContext,
  body: AlternativesVoteBody,
  options: { controlsProjection?: boolean } = {},
): Promise<AlternativesVoteDto> {
  const { actor, document } = ctx;
  if (!canRecordResults(actor)) {
    fail(403, "No tienes permiso para realizar esta acción");
  }
  assertNotFinal(ctx);
  assertSessionOpen(ctx.assembly.status);
  const optionIds = body.options.map((option) =>
    option.items.map((item) => item.id),
  );
  const allIds = optionIds.flat();
  const loaded = await findAmendments(
    db,
    and(eq(amendments.documentId, document.id), inArray(amendments.id, allIds)),
  );
  if (
    loaded.length !== allIds.length ||
    !loaded.every((row) => isVisible(ctx, row))
  ) {
    fail(404, "Enmienda no encontrada");
  }
  const byId = new Map(loaded.map((row) => [row.id, row]));

  return recordMultiAmendmentVote(ctx, {
    items: body.options.flatMap((option) => option.items),
    loaded: byId,
    decisionKind: "alternatives",
    note: body.note ?? null,
    // The session is still open and the split is the one on screen, under
    // the assembly's lock (the vote also goes on screen).
    underLock: (tx) =>
      assertAlternativesUnderLock(tx, {
        assemblyId: ctx.assembly.id,
        documentId: document.id,
        options: optionIds,
      }),
    decide: (tx) => alternativesVotePlan(tx, ctx, body, optionIds),
    project:
      body.project !== false &&
      canModerate(actor) &&
      options.controlsProjection === true,
  });
}

/**
 * What a vote between alternatives records and does to each amendment
 * (decideAlternatives), counted with the transaction that records it under
 * the assembly's lock: a registered vote's ballots and the members present
 * come from the latest headcount, which a headcount write cannot replace
 * until the vote commits. 422 for more votes than members present; 409
 * `vote_tie` (VOTE_TIE_REASON, `undecided` "tie" or "short") when no
 * option wins and the Mesa did not say what to do.
 */
async function alternativesVotePlan(
  tx: Tx,
  ctx: DocumentAmendmentContext,
  body: AlternativesVoteBody,
  optionIds: string[][],
): Promise<MultiAmendmentVotePlan> {
  // A registered vote takes each option's votes, the abstentions and those
  // who did not vote from each delegation's ballot (user's decision of
  // 2026-11-21), whatever the body counted.
  const rollCall =
    body.method === "roll_call"
      ? await resolveRollCallBallots(
          tx,
          ctx.assembly.id,
          body.ballots ?? [],
          body.options.length,
          body.rollCallHeadcountId,
        )
      : null;
  if (rollCall) {
    body = {
      ...body,
      options: body.options.map((option, index) => ({
        ...option,
        count: rollCall.counts.options[index] ?? 0,
      })),
      abstentions: rollCall.counts.abstentions,
      blank: 0,
      invalid: 0,
      notCast: rollCall.counts.notCast,
    };
  }
  // The members present come from the roll call, or else from the Mesa's
  // latest headcount.
  const counted: VoteInput = {
    method: body.method,
    abstentions: body.abstentions ?? 0,
    blank: body.blank ?? 0,
    invalid: body.invalid ?? 0,
    notCast: body.notCast ?? 0,
    present: null,
    note: body.note ?? null,
  };
  const based = rollCall
    ? {
        vote: { ...counted, present: rollCall.counts.present },
        headcountId: rollCall.headcountId,
      }
    : await withHeadcount(
        tx,
        ctx.assembly.id,
        // The count the form showed (CON-3): checked when it is the base.
        { ...counted, expectedHeadcountId: body.expectedHeadcountId },
        ctx.settings,
      );
  const present = based.vote.present ?? null;
  // Absolute in a reform of the Estatutos or a regulation (RRI art. 65.5).
  const majority = amendmentVoteMajority(ctx.document.kind);
  const outcome = computeAlternativesOutcome(
    {
      options: body.options.map((option) => option.count),
      abstentions: body.abstentions ?? 0,
      blank: body.blank ?? 0,
      invalid: body.invalid ?? 0,
      present,
    },
    majority,
    ctx.settings,
  );
  if (outcome.inconsistent) {
    fail(422, "Los votos emitidos superan a los miembros presentes", {
      reasons: [{ index: -1, reason: "inconsistent_counts" }],
    });
  }
  const winner = outcome.winner;
  if (winner === null && !body.tieResolution) {
    fail(
      409,
      outcome.undecided === "short"
        ? "Ninguna opción alcanza la mayoría: la Mesa decide qué hacer"
        : "Empate: la Mesa decide qué hacer",
      { reason: VOTE_TIE_REASON, undecided: outcome.undecided },
    );
  }
  const tieResolution = winner === null ? (body.tieResolution ?? null) : null;
  // The winner approved, or kept undecided to be voted against the original
  // text, only the others rejected (user's decision of 2026-11-21).
  const winnerOutcome =
    winner !== null ? (body.winnerOutcome ?? "approve") : null;
  const statusOf = (
    index: number,
  ): Extract<AmendmentStatus, "approved" | "rejected"> | null =>
    winner !== null
      ? index === winner
        ? winnerOutcome === "keep"
          ? null
          : "approved"
        : "rejected"
      : tieResolution === "reject_all"
        ? "rejected"
        : null;
  return {
    statusOf: (id) =>
      statusOf(optionIds.findIndex((option) => option.includes(id))),
    payloadOf: (id) => {
      const index = optionIds.findIndex((option) => option.includes(id));
      return {
        method: "vote",
        alternatives: true,
        option: index,
        optionCount: body.options[index]!.count,
        winningOption: winner,
        ...(tieResolution ? { tieResolution } : {}),
        ...(winnerOutcome === "keep" ? { winnerOutcome } : {}),
      };
    },
    vote: {
      method: body.method,
      inFavor: 0,
      against: 0,
      abstentions: body.abstentions ?? 0,
      blank: body.blank ?? 0,
      invalid: body.invalid ?? 0,
      notCast: body.notCast ?? 0,
      present,
      headcountId: based.headcountId,
      majority,
      result: winner !== null ? "approved" : "rejected",
      note: body.note ?? null,
      options: body.options.map((option, index) => ({
        amendmentIds: optionIds[index]!,
        count: option.count,
      })),
      winningOption: winner,
      tieResolution,
      winnerOutcome: winnerOutcome === "keep" ? "keep" : null,
      ballots: rollCall?.ballots ?? null,
    },
    decisionPayload: {
      winningOption: winner,
      ...(tieResolution ? { tieResolution } : {}),
      ...(winnerOutcome === "keep" ? { winnerOutcome } : {}),
    },
  };
}

/**
 * computeApprovalWarnings for several amendments approved by one vote,
 * merged: each against the document's approved amendments and its live
 * "incompatible" links (seen from either end), leaving out the amendments of
 * the vote itself (`voted`). Null when none was approved.
 */
export function collectApprovalWarnings(input: {
  targets: { id: string; ops: AmendmentOp[] }[];
  approved: { id: string; ops: AmendmentOp[] }[];
  links: { fromId: string; toId: string }[];
  live: ReadonlySet<string>;
  voted: ReadonlySet<string>;
}): ApprovalWarnings | null {
  if (input.targets.length === 0) return null;
  const overlaps: string[] = [];
  const incompatible: string[] = [];
  for (const target of input.targets) {
    const linked = input.links.flatMap((link) =>
      link.fromId === target.id
        ? [link.toId]
        : link.toId === target.id
          ? [link.fromId]
          : [],
    );
    const found = computeApprovalWarnings(
      target,
      input.approved,
      linked.filter((id) => input.live.has(id)),
    );
    overlaps.push(...found.overlapsWithApproved);
    incompatible.push(...found.incompatible);
  }
  return {
    overlapsWithApproved: unique(overlaps.filter((id) => !input.voted.has(id))),
    incompatible: unique(incompatible.filter((id) => !input.voted.has(id))),
  };
}

/**
 * approvalWarnings for every amendment a vote approved, read once under the
 * vote's locks (the approved amendments, the "incompatible" links of all of
 * them and the status of what they link to) and merged in memory
 * (collectApprovalWarnings), not two or three reads per amendment.
 */
async function votedApprovalWarnings(
  tx: Tx,
  documentId: string,
  input: {
    targets: { id: string; ops: AmendmentOp[] }[];
    voted: ReadonlySet<string>;
  },
): Promise<ApprovalWarnings | null> {
  if (input.targets.length === 0) return null;
  const targetIds = input.targets.map((target) => target.id);
  const approved = await tx
    .select({ id: amendments.id, ops: amendments.ops })
    .from(amendments)
    .where(
      and(
        eq(amendments.documentId, documentId),
        eq(amendments.status, "approved"),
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
          inArray(amendmentRelations.fromId, targetIds),
          inArray(amendmentRelations.toId, targetIds),
        ),
      ),
    );
  const linkedIds = unique(links.flatMap((link) => [link.fromId, link.toId]));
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
  return collectApprovalWarnings({
    targets: input.targets,
    approved,
    links,
    live: new Set(live.map((row) => row.id)),
    voted: input.voted,
  });
}

/**
 * What one vote on several amendments records and does to each
 * (recordMultiAmendmentVote).
 */
interface MultiAmendmentVotePlan {
  statusOf: (
    id: string,
  ) => Extract<AmendmentStatus, "approved" | "rejected"> | null;
  payloadOf: (id: string) => Record<string, unknown>;
  vote: Omit<
    typeof votes.$inferInsert,
    "assemblyId" | "subjectType" | "subjectId" | "recordedByUserId"
  >;
  decisionPayload: Record<string, unknown>;
}

/**
 * One vote that decides several amendments of the document at once: a vote
 * between alternatives (decideAlternatives) or on a bloc (decideBlocVote).
 * In one transaction: `underLock` checks under the assembly's share lock
 * (assembly before document, "Row locks"), and `decide` counts the vote
 * under it, so the latest headcount it reads holds until the vote commits
 * (a headcount write waits for that lock); every amendment, what its
 * transactional replaces and the other transactionals over any of them are
 * locked in one ordered pass, and each must still be open, admitted and
 * public (a transactional, accepted by its parties and with its sources
 * admitted), else 409 for the whole vote; then the vote and its decision,
 * and each amendment the plan's `statusOf` says: approved or rejected with
 * `outcomeVoteId` on the vote (closing the transactionals over it, an
 * approved transactional replacing its sources, as a single vote does), or
 * left undecided with a trace (`amendment_vote_without_effect`). Returns
 * the decision, the amendments and what the approved ones now collide with
 * outside the vote.
 */
async function recordMultiAmendmentVote(
  ctx: DocumentAmendmentContext,
  input: {
    items: { id: string; updatedAt: string }[];
    loaded: Map<string, LoadedAmendment>;
    decisionKind: DecisionKind;
    note: string | null;
    underLock: (tx: Tx) => Promise<void>;
    decide: (tx: Tx) => Promise<MultiAmendmentVotePlan>;
    project: boolean;
  },
): Promise<AlternativesVoteDto> {
  const { actor, document, now } = ctx;
  const allIds = input.items.map((item) => item.id);
  const allSet = new Set(allIds);
  const seenAt = new Map(input.items.map((item) => [item.id, item.updatedAt]));
  const byId = input.loaded;
  const sourcesOf = (id: string) => {
    const row = byId.get(id)!;
    return row.kind === "transactional"
      ? row.sources.map((source) => source.sourceId)
      : [];
  };
  const base = {
    assemblyId: ctx.assembly.id,
    documentId: document.id,
    entityType: "amendment" as const,
    actor,
  };

  const result = await db.transaction(async (tx) => {
    await input.underLock(tx);
    const plan = await input.decide(tx);
    const { agendaItemId } = await lockDocument(tx, document.id, "share");
    // The amendments, what their transactionals replace and the other
    // transactionals over any of them (which deciding them closes), in one
    // ordered pass.
    const allSources = unique(allIds.flatMap(sourcesOf));
    const found = await findCompetitors(
      tx,
      document.id,
      null,
      unique([...allIds, ...allSources]),
    );
    const competitors: Competitors = {
      sourceMap: found.sourceMap,
      ids: found.ids.filter((id) => !allSet.has(id)),
    };
    const locked = await lockAmendments(
      tx,
      document.id,
      unique([...allIds, ...allSources, ...competitors.ids]),
    );
    const lockedById = new Map(locked.map((row) => [row.id, row]));
    for (const id of allIds) {
      const row = lockedById.get(id);
      // Sent back for a correction (a draft again): not in the debate, not
      // decided.
      if (row?.status === "draft") {
        fail(409, "Alguna enmienda no está admitida", {
          reason: AMENDMENTS_NOT_ADMITTED_REASON,
        });
      }
      if (!row || row.status !== "submitted") {
        fail(409, "Alguna enmienda ya está decidida. Recarga la página", {
          reason: AMENDMENTS_DECIDED_REASON,
        });
      }
      if (row.admission !== "admitted") {
        fail(409, "Alguna enmienda no está admitida", {
          reason: AMENDMENTS_NOT_ADMITTED_REASON,
        });
      }
      if (!row.publishedAt) {
        fail(
          409,
          "La Secretaría tiene que publicar cada enmienda antes de decidirla",
          { reason: AMENDMENTS_NOT_PUBLISHED_REASON },
        );
      }
    }
    const transactionalIds = allIds.filter(
      (id) => byId.get(id)!.kind === "transactional",
    );
    if (transactionalIds.length > 0) {
      const parties = await lockParties(tx, transactionalIds, "share");
      for (const id of transactionalIds) {
        if (
          authorsApproval({
            kind: "transactional",
            acceptances: parties.filter((party) => party.amendmentId === id),
          }) !== "accepted"
        ) {
          fail(409, AWAITS_AUTHORS_MESSAGE, {
            reason: AMENDMENTS_AWAIT_AUTHORS_REASON,
          });
        }
        const sources = sourcesOf(id);
        if (
          sourcesAwaitAdmission(
            locked.filter((row) => sources.includes(row.id)),
          )
        ) {
          fail(409, AWAITS_ADMISSION_MESSAGE, {
            reason: AMENDMENTS_SOURCES_ADMISSION_REASON,
          });
        }
      }
    }

    const decisionId = cuid();
    const [voteRow] = await tx
      .insert(votes)
      .values({
        ...plan.vote,
        assemblyId: ctx.assembly.id,
        subjectType: "decision",
        subjectId: decisionId,
        recordedByUserId: actor.user.id,
      })
      .returning();
    const [decision] = await tx
      .insert(decisions)
      .values({
        id: decisionId,
        assemblyId: ctx.assembly.id,
        kind: input.decisionKind,
        method: "vote",
        voteId: voteRow!.id,
        subjectIds: allIds,
        note: input.note,
        decidedByUserId: actor.user.id,
      })
      .returning();
    await recordEvent(tx, {
      ...base,
      entityType: "vote",
      entityId: voteRow!.id,
      type: "vote_recorded",
      payload: {
        subjectType: "decision",
        subjectId: decisionId,
        result: voteRow!.result,
      },
    });
    await recordEvent(tx, {
      ...base,
      entityType: "decision",
      entityId: decisionId,
      type: "decision_recorded",
      payload: {
        kind: input.decisionKind,
        method: "vote",
        subjectIds: allIds,
        ...plan.decisionPayload,
      },
    });

    const decided: {
      id: string;
      code: string | null;
      status: AmendmentStatus;
    }[] = [];
    for (const id of allIds) {
      const amendment = byId.get(id)!;
      const status = plan.statusOf(id);
      const payload = {
        ...plan.payloadOf(id),
        voteId: voteRow!.id,
        decisionId,
      };
      if (!status) {
        // Left undecided by the vote: the amendment's history still says it
        // was voted. Its token moves on, so the same request sent twice
        // (two consoles, a retry) records one vote and the second gets 409.
        await touchVotedWithoutEffect(tx, id, seenAt.get(id)!, amendment);
        await recordEvent(tx, {
          ...base,
          entityId: id,
          type: "amendment_vote_without_effect",
          payload,
        });
        continue;
      }
      const updated = await tx
        .update(amendments)
        .set({
          status,
          approvalMethod: status === "approved" ? "vote" : null,
          outcomeVoteId: voteRow!.id,
          outcomeNote: input.note,
          decidedAt: now,
        })
        .where(
          and(
            eq(amendments.id, id),
            eq(amendments.status, "submitted"),
            eq(amendments.admission, "admitted"),
            buildOptimisticLockCondition(amendments.updatedAt, seenAt.get(id)!),
          ),
        )
        .returning({ id: amendments.id });
      if (updated.length === 0) {
        fail(
          409,
          `${amendment.code ?? "Una enmienda"} ha cambiado. Recarga la página`,
          STALE_WRITE_DATA,
        );
      }
      await recordEvent(tx, {
        ...base,
        entityId: id,
        type:
          status === "approved" ? "amendment_approved" : "amendment_rejected",
        payload,
      });
      const sources = sourcesOf(id);
      if (status === "approved" && sources.length > 0) {
        await replaceSources(tx, {
          assemblyId: ctx.assembly.id,
          documentId: document.id,
          actor,
          now,
          transactional: { id, code: amendment.code },
          sources: locked.filter((row) => sources.includes(row.id)),
          competitors: lockedCompetitors(competitors, locked),
          allowTransacted: true,
        });
      }
      decided.push({ id, code: amendment.code, status });
    }
    if (decided.length > 0) {
      await closeDependents(tx, ctx, competitors, locked, decided);
    }

    // What the approved ones now collide with outside this vote.
    const approvedIds = decided
      .filter((entry) => entry.status === "approved")
      .map((entry) => entry.id);
    const warnings = await votedApprovalWarnings(tx, document.id, {
      targets: approvedIds.map((id) => byId.get(id)!),
      voted: allSet,
    });
    const projected =
      input.project &&
      (await pointLiveVote(tx, {
        assemblyId: ctx.assembly.id,
        voteId: voteRow!.id,
        actor,
        subject: { documentId: document.id, agendaItemId, amendmentId: null },
      }));
    return { voteRow: voteRow!, decision: decision!, warnings, projected };
  });

  // In one pass (amendmentDtos), not one amendmentDto per id at once: a bloc
  // of 12-17 took that many connections of the pool as the vote went out.
  // Every id was checked visible before the vote. In the order given.
  const dtos = await amendmentDtos(ctx, allIds);
  return {
    decision: {
      id: result.decision.id,
      kind: result.decision.kind,
      method: result.decision.method,
      subjectIds: result.decision.subjectIds,
      note: result.decision.note,
      vote: toVoteDto(result.voteRow),
      decidedAt: result.decision.decidedAt.toISOString(),
    },
    amendments: allIds.flatMap((id) => dtos.get(id) ?? []),
    warnings: result.warnings,
    projected: result.projected,
  };
}

// Votes on a bloc ---------------------------------------------------------------

/**
 * One vote on a bloc of amendments (POST .../amendments/bloc-vote; user's
 * decision of 2026-11-21): carried, every one is approved; not carried,
 * every one is rejected, all pointing at that vote (decision kind "bloc").
 * The majority is the one the document's amendments need (absolute on the
 * Estatutos and the regulations, RRI art. 65.5), any counted method, a
 * registered one with each delegation's ballot (withHeadcount). Everything
 * as recordMultiAmendmentVote: one amendment that cannot be decided refuses
 * the whole vote, and so do alternatives on screen among them. Reopening
 * one voids the vote and reopens the whole bloc (alternativesVoteSiblings).
 */
export async function decideBlocVote(
  ctx: DocumentAmendmentContext,
  body: BlocVoteBody,
  options: { controlsProjection?: boolean } = {},
): Promise<BlocVoteDto> {
  const { actor, document } = ctx;
  if (!canRecordResults(actor)) {
    fail(403, "No tienes permiso para realizar esta acción");
  }
  assertNotFinal(ctx);
  assertSessionOpen(ctx.assembly.status);
  const ids = body.items.map((item) => item.id);
  await assertNotOnScreenAsAlternatives(ctx.assembly.id, ids);
  const loaded = await findAmendments(
    db,
    and(eq(amendments.documentId, document.id), inArray(amendments.id, ids)),
  );
  if (
    loaded.length !== ids.length ||
    !loaded.every((row) => isVisible(ctx, row))
  ) {
    fail(404, "Enmienda no encontrada");
  }
  const byId = new Map(loaded.map((row) => [row.id, row]));
  // In text order, as the bloc on screen lists them.
  const ordered = [...ids].sort(
    (a, b) =>
      (byId.get(a)!.positionKey ?? 0) - (byId.get(b)!.positionKey ?? 0) ||
      a.localeCompare(b),
  );
  return recordMultiAmendmentVote(ctx, {
    items: body.items,
    loaded: byId,
    decisionKind: "bloc",
    note: body.vote.note ?? null,
    underLock: (tx) => lockOpenSession(tx, ctx.assembly.id),
    // Counted under that lock, which a headcount write waits for.
    decide: async (tx) => {
      // The members present come from the Mesa's latest headcount unless
      // typed; a registered vote's counts come from each delegation's ballot.
      const based = await withHeadcount(
        tx,
        ctx.assembly.id,
        body.vote,
        ctx.settings,
      );
      // Absolute in a reform of the Estatutos or a regulation (RRI art. 65.5).
      const evaluated = evaluateVoteInput(
        based.vote,
        ctx.settings,
        amendmentVoteMajority(document.kind),
      );
      const status =
        evaluated.outcome.result === "approved" ? "approved" : "rejected";
      return {
        statusOf: () => status,
        payloadOf: () => ({
          method: "vote",
          bloc: true,
          blocSize: ids.length,
          inFavor: based.vote.inFavor ?? 0,
          against: based.vote.against ?? 0,
          abstentions: based.vote.abstentions ?? 0,
          blank: based.vote.blank ?? 0,
          invalid: based.vote.invalid ?? 0,
          notCast: based.vote.notCast ?? 0,
        }),
        vote: {
          method: based.vote.method,
          ...voteCounts(based.vote),
          headcountId: based.headcountId,
          majority: evaluated.majority,
          result: evaluated.outcome.result,
          note: based.vote.note ?? null,
          ballots: based.ballots ?? null,
          blocAmendmentIds: ordered,
        },
        decisionPayload: { result: evaluated.outcome.result },
      };
    },
    project:
      body.project !== false &&
      canModerate(actor) &&
      options.controlsProjection === true,
  });
}
