import { fail } from "../core/http";
import { and, eq, inArray } from "drizzle-orm";
import type { Tx } from "../../db/types";
import {
  amendmentAcceptances,
  amendmentSources,
  amendments,
} from "../../db/schema";
import type { AmendmentStatus } from "../../../shared/constants/domain";
import { STALE_WRITE_DATA } from "../optimisticLock";
import type { Actor } from "./actor";
import { recordEvent } from "./events";
import { authorsApproval } from "./reviewState";
import {
  closeTransactionalsOver,
  inadmissibleSourcePlan,
  reopenTransactionalsClosedBy,
  transactionalsOverIds,
  type RestoreRow,
} from "./transactionalClosure";
import { sourcesToReplace, unique } from "./amendmentRules";
import {
  type DocumentAmendmentContext,
  findAmendments,
  loadedMainAuthor,
} from "./amendmentContext";
import {
  type Competitors,
  type LockedAmendment,
  lockedCompetitors,
  type lockParties,
} from "./amendmentLocks";

/**
 * What closes with an amendment (part of amendments.ts, MAN-11): the
 * closers that docs/amendments.md ("replaceSources") and
 * amendmentClosers.test.ts require of every writer of a closed status, and
 * their reverse.
 */

/**
 * Closes the pending transactionals over amendments this path just settled
 * (closeTransactionalsOver): `dependents` are the transactionals over them
 * (findCompetitors), locked in the same ordered pass as those amendments.
 */
export function closeDependents(
  tx: Tx,
  ctx: DocumentAmendmentContext,
  dependents: Competitors,
  locked: Iterable<LockedAmendment>,
  closed: { id: string; code: string | null; status: AmendmentStatus }[],
): Promise<string[]> {
  const { sourceMap, rows } = lockedCompetitors(dependents, locked);
  return closeTransactionalsOver(tx, {
    assemblyId: ctx.assembly.id,
    documentId: ctx.document.id,
    actor: ctx.actor,
    now: ctx.now,
    sourceMap,
    closed,
    candidates: rows,
  });
}

/**
 * Brings back the transactionals closed over `reopened`
 * (reopenTransactionalsClosedBy), once this path put them back to
 * undecided: `reopened` are their rows as locked before, `reopenedAs` what
 * else the reopening changed (readmission also admits them). `locked`
 * holds them and restoreLockIds, locked in the same ordered pass, and
 * `parties` the acceptances of the transactionals over them
 * (transactionalsOverIds), locked after.
 */
export function restoreDependents(
  tx: Tx,
  ctx: DocumentAmendmentContext,
  sourceMap: ReadonlyMap<string, readonly string[]>,
  locked: Iterable<LockedAmendment>,
  parties: Awaited<ReturnType<typeof lockParties>>,
  reopened: LockedAmendment[],
  reopenedAs: Partial<RestoreRow> = {},
): Promise<string[]> {
  return reopenTransactionalsClosedBy(tx, {
    assemblyId: ctx.assembly.id,
    documentId: ctx.document.id,
    actor: ctx.actor,
    sourceMap,
    reopened: reopened.map((row) => ({ id: row.id, code: row.code })),
    locked,
    reopenedAs,
    parties,
  });
}

/**
 * Declared inadmissible, amendments leave the open transactionals over them
 * (inadmissibleSourcePlan; user's decision of 2026-11-19): one with another
 * parent left goes on without them, and their main authors stop being its
 * parties unless they are through another parent; one with nothing else
 * left lapses. `dependents` are the transactionals over them
 * (findCompetitors), locked in the same ordered pass as those amendments.
 * Returns the ones that go on without them.
 */
export async function settleTransactionalsOverInadmissible(
  tx: Tx,
  ctx: DocumentAmendmentContext,
  dependents: Competitors,
  locked: Iterable<LockedAmendment>,
  inadmissible: { id: string; code: string | null }[],
): Promise<string[]> {
  const { sourceMap, rows } = lockedCompetitors(dependents, locked);
  const plan = inadmissibleSourcePlan(
    sourceMap,
    inadmissible.map((row) => row.id),
    rows,
  );
  const codeOf = new Map(inadmissible.map((row) => [row.id, row.code]));

  if (plan.lapse.length > 0) {
    const lapsed = await tx
      .update(amendments)
      .set({ status: "lapsed", decidedAt: ctx.now, outcomeNote: null })
      .where(
        and(
          inArray(
            amendments.id,
            plan.lapse.map((entry) => entry.id),
          ),
          eq(amendments.status, "submitted"),
        ),
      )
      .returning({ id: amendments.id });
    const done = new Set(lapsed.map((row) => row.id));
    for (const entry of plan.lapse) {
      if (!done.has(entry.id)) continue;
      await recordEvent(tx, {
        assemblyId: ctx.assembly.id,
        documentId: ctx.document.id,
        entityType: "amendment",
        entityId: entry.id,
        type: "amendment_lapsed",
        payload: {
          reason: "sources_inadmissible",
          sourceIds: entry.sourceIds,
          sourceCodes: entry.sourceIds.map((id) => codeOf.get(id) ?? null),
        },
        actor: ctx.actor,
      });
    }
  }

  if (plan.drop.length === 0) return [];
  const remaining = unique(plan.drop.flatMap((entry) => entry.remainingIds));
  const mainAuthors = new Map(
    (await findAmendments(tx, inArray(amendments.id, remaining))).map((row) => [
      row.id,
      loadedMainAuthor(row),
    ]),
  );
  for (const entry of plan.drop) {
    await tx
      .delete(amendmentSources)
      .where(
        and(
          eq(amendmentSources.transactionalId, entry.id),
          inArray(amendmentSources.sourceId, entry.sourceIds),
        ),
      );
    // Its parties are the main authors of the parents left.
    const keep = new Set(
      entry.remainingIds
        .map((id) => mainAuthors.get(id))
        .filter((id): id is string => !!id),
    );
    const parties = await tx
      .select({
        id: amendmentAcceptances.id,
        memberId: amendmentAcceptances.memberId,
      })
      .from(amendmentAcceptances)
      .where(eq(amendmentAcceptances.amendmentId, entry.id));
    const leaving = parties
      .filter((party) => !keep.has(party.memberId))
      .map((party) => party.id);
    if (leaving.length > 0) {
      await tx
        .delete(amendmentAcceptances)
        .where(inArray(amendmentAcceptances.id, leaving));
    }
    for (const sourceId of entry.sourceIds) {
      await recordEvent(tx, {
        assemblyId: ctx.assembly.id,
        documentId: ctx.document.id,
        entityType: "amendment",
        entityId: entry.id,
        type: "transactional_source_dropped",
        payload: {
          sourceId,
          sourceCode: codeOf.get(sourceId) ?? null,
          reason: "inadmissible",
        },
        actor: ctx.actor,
      });
    }
  }
  return plan.drop.map((entry) => entry.id);
}

/**
 * Admitted, late amendments that are parents of a transactional already in
 * force (validated, or the Mesa's, and accepted by every main author) are
 * replaced by it now (replaceSources), as its other parents were: until the
 * assembly's decision they stayed linked and undecided
 * (isPendingLateSource). `sourceMap`, `locked` and `parties` are those of
 * the transactionals over them (transactionalsOverIds), locked with them.
 */
export async function replaceAdmittedInForce(
  tx: Tx,
  ctx: DocumentAmendmentContext,
  sourceMap: ReadonlyMap<string, readonly string[]>,
  locked: LockedAmendment[],
  parties: Awaited<ReturnType<typeof lockParties>>,
  admitted: LockedAmendment[],
): Promise<void> {
  if (admitted.length === 0) return;
  const overIds = transactionalsOverIds(
    sourceMap,
    admitted.map((row) => row.id),
  );
  const replaced = new Set<string>();
  for (const transactional of locked) {
    if (
      !overIds.includes(transactional.id) ||
      transactional.kind !== "transactional" ||
      transactional.status !== "submitted" ||
      transactional.validatedAt === null ||
      authorsApproval({
        kind: "transactional",
        acceptances: parties.filter(
          (party) => party.amendmentId === transactional.id,
        ),
      }) !== "accepted"
    ) {
      continue;
    }
    const sources = admitted
      .filter(
        (row) =>
          !replaced.has(row.id) &&
          (sourceMap.get(transactional.id) ?? []).includes(row.id),
      )
      .map((row) => ({
        ...row,
        admission: "admitted" as const,
        validatedAt: row.validatedAt ?? ctx.now,
      }));
    if (sources.length === 0) continue;
    await replaceSources(tx, {
      assemblyId: ctx.assembly.id,
      documentId: ctx.document.id,
      actor: ctx.actor,
      now: ctx.now,
      transactional: { id: transactional.id, code: transactional.code },
      sources,
      competitors: lockedCompetitors(
        {
          sourceMap: new Map(
            [...sourceMap].map(([id, list]) => [id, [...list]]),
          ),
          ids: overIds.filter((id) => id !== transactional.id),
        },
        locked,
      ),
    });
    for (const row of sources) replaced.add(row.id);
  }
}

/**
 * A transactional replaces the amendments it groups (docs/design.md,
 * "Transactionals"): once the Secretaría validated it (or the Mesa presented
 * it) and every main author accepted it, whichever comes last, its sources
 * become `transacted` (amendment_transacted) and it follows the normal flow.
 * The other transactionals still open over any of those amendments can no
 * longer go through: they lapse (amendment_lapsed, reason
 * "sources_transacted"), so their authors and parties see it in their news
 * and nobody is asked to answer them any more.
 * The caller holds the locks of the transactional, of `sources` and of the
 * competitors (findCompetitors, lockAmendments). A source that is no longer
 * open fails 409 (sourcesToReplace); with `allowTransacted` (approving a
 * transactional presented under the earlier rule, which replaced its
 * sources only on approval) one already `transacted` is left as it is.
 */
export async function replaceSources(
  tx: Tx,
  input: {
    assemblyId: string;
    documentId: string;
    actor: Actor;
    now: Date;
    transactional: { id: string; code: string | null };
    sources: LockedAmendment[];
    competitors: { sourceMap: Map<string, string[]>; rows: LockedAmendment[] };
    allowTransacted?: boolean;
  },
): Promise<void> {
  const plan = sourcesToReplace(input.sources, input.allowTransacted);
  if ("message" in plan) fail(409, plan.message);
  if (plan.ids.length === 0) return;
  const transacted = await tx
    .update(amendments)
    .set({ status: "transacted", decidedAt: input.now })
    .where(
      and(inArray(amendments.id, plan.ids), eq(amendments.status, "submitted")),
    )
    .returning({ id: amendments.id });
  if (transacted.length !== plan.ids.length) {
    fail(
      409,
      "Las enmiendas han cambiado. Recarga la página",
      STALE_WRITE_DATA,
    );
  }
  for (const row of transacted) {
    await recordEvent(tx, {
      assemblyId: input.assemblyId,
      documentId: input.documentId,
      entityType: "amendment",
      entityId: row.id,
      type: "amendment_transacted",
      payload: {
        transactionalId: input.transactional.id,
        code: input.transactional.code,
      },
      actor: input.actor,
    });
  }

  const replaced = new Set(plan.ids);
  const closing = input.competitors.rows
    .filter(
      (row) =>
        row.id !== input.transactional.id &&
        row.status === "submitted" &&
        (input.competitors.sourceMap.get(row.id) ?? []).some((id) =>
          replaced.has(id),
        ),
    )
    .map((row) => row.id);
  if (closing.length === 0) return;
  const lapsed = await tx
    .update(amendments)
    .set({ status: "lapsed", decidedAt: input.now, outcomeNote: null })
    .where(
      and(inArray(amendments.id, closing), eq(amendments.status, "submitted")),
    )
    .returning({ id: amendments.id });
  for (const row of lapsed) {
    await recordEvent(tx, {
      assemblyId: input.assemblyId,
      documentId: input.documentId,
      entityType: "amendment",
      entityId: row.id,
      type: "amendment_lapsed",
      payload: {
        reason: "sources_transacted",
        transactionalId: input.transactional.id,
        code: input.transactional.code,
      },
      actor: input.actor,
    });
  }
}
