import { fail } from "../core/http";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "../../db";
import type { Tx } from "../../db/types";
import {
  amendmentAcceptances,
  amendmentAuthors,
  amendmentPositions,
  amendmentSources,
  amendments,
  transactionalRevisionAcceptances,
  transactionalRevisions,
} from "../../db/schema";
import { cuid } from "../../db/schema/common";
import type { AcceptanceDecision } from "../../../shared/constants/domain";
import { OPEN_REVISION_STATUSES } from "../../../shared/constants/domain";
import { PERMISSION_KEYS } from "../../../shared/constants/permissions";
import type {
  AcceptanceBody,
  AmendmentDto,
  TransactionalBody,
  TransactionalRevisionBody,
} from "../../../shared/types/api";
import { canProposeTransactional } from "../../../shared/utils/amendmentStateRules";
import { STALE_WRITE_DATA } from "../optimisticLock";
import {
  actsFor,
  canModerate,
  canReviewAmendments,
  UNLINKED_ACCOUNT_MESSAGE,
} from "./actor";
import { recordEvent } from "./events";
import {
  loadExecutiveMemberIds,
  requireAmendmentBodyMembers,
} from "./executiveMembers";
import { assertOpImagesBelong } from "./documentImages";
import {
  authorsApproval,
  pickMainAuthor,
  transactionalSourcesMessage,
} from "./reviewState";
import {
  amendmentSortKey,
  buildAcceptanceParties,
  canReviseTransactional,
  CLOSED_SOURCES_MESSAGE,
  prepareAmendmentOps,
  sourcesAreOpen,
  type StoredAmendmentMeta,
  unauthorizedTransactionalAuthors,
  unique,
} from "./amendmentRules";
import {
  type AmendmentContext,
  assertAmendable,
  assertMembers,
  assertNotFinal,
  assertValidOps,
  type DocumentAmendmentContext,
  findAmendments,
  isVisible,
  loadBaseBlocks,
  loadedMainAuthor,
  originalAmendments,
  originalMainAuthors,
  otherInsertedIds,
  partiesOf,
  mainAuthorOrFail,
} from "./amendmentContext";
import {
  findCompetitors,
  lockAmendments,
  lockDocument,
  lockedCompetitors,
  lockOpenSources,
  lockParties,
} from "./amendmentLocks";
import { replaceSources } from "./amendmentClosing";
import { amendmentDto } from "./amendmentDtos";
import { numberAmendments } from "./amendmentNumbering";
import { instantReview } from "./amendmentSubmission";

/**
 * Transactionals (part of amendments.ts, MAN-11): proposing one, the
 * parties' acceptance, and inclusions of more amendments (revisions).
 */

// Transactionals -------------------------------------------------------------

/**
 * A transactional over published, undecided amendments of the document
 * (docs/design.md, "Transactionals"). Its parties are the main authors of
 * those amendments. Proposed by a member, it waits for every party to
 * accept it ("pending_authors"), then for the Secretaría's validation, and
 * then replaces them. Proposed by the Mesa, it is validated and published at
 * once and replaces them when their main authors accept it in the room.
 */
export async function createTransactionalAmendment(
  ctx: DocumentAmendmentContext,
  body: TransactionalBody,
): Promise<AmendmentDto> {
  const { actor, document, now } = ctx;
  assertAmendable(ctx);

  const sources = await findAmendments(
    db,
    and(
      eq(amendments.documentId, document.id),
      inArray(amendments.id, body.sourceIds),
    ),
  );
  if (
    sources.length !== body.sourceIds.length ||
    !sources.every((source) => isVisible(ctx, source))
  ) {
    fail(404, "Enmienda no encontrada");
  }
  // Reviewers and the Mesa also see unpublished amendments: a transactional
  // only builds on what everyone can read, and on a transactional only once
  // it replaced what it groups.
  const unopen = transactionalSourcesMessage(
    sources.map((source) => ({
      ...source,
      authorsApproval: authorsApproval(source),
    })),
  );
  if (unopen) fail(409, unopen);

  const sourceAuthorIds = unique(
    sources.flatMap((source) =>
      source.authors.map((author) => author.memberId),
    ),
  );
  // The parties come from the database, so proposing one over an office's
  // amendment needs nothing from the body. Its co-authors do: every
  // executive office is named by its real id, never by the generic "CEA"
  // one (422 `executive_author`).
  await requireAmendmentBodyMembers(db, actor, {
    listed: body.authorMemberIds,
    named: body.mainAuthorMemberId,
  });
  const moderate = canModerate(actor);
  const canCreate = actor.can(PERMISSION_KEYS.AMENDMENT_CREATE);
  // Presents amendments but acts for no member: tell it how to fix that.
  if (!moderate && canCreate && !actor.memberId) {
    fail(403, UNLINKED_ACCOUNT_MESSAGE);
  }
  if (
    !canProposeTransactional({
      moderate,
      canCreate,
      actorMemberId: actor.memberId,
      isParty:
        ctx.isPresenter ||
        actsFor(
          actor,
          (await originalAmendments(document.id, sources)).flatMap((row) =>
            row.authors.map((author) => author.memberId),
          ),
        ),
      anyone: ctx.settings.transactionalProposers === "anyone",
    })
  ) {
    fail(403, "No tienes permiso para proponer transaccionales");
  }

  let authorIds: string[];
  if (moderate) {
    authorIds = unique(
      body.authorMemberIds ?? (actor.memberId ? [actor.memberId] : []),
    );
  } else {
    // Co-authors among those involved: the authors of what it groups and
    // the document's main presenter.
    // Any executive area may also be named: see
    // unauthorizedTransactionalAuthors.
    authorIds = unique([
      ...(actor.memberId ? [actor.memberId] : []),
      ...(body.authorMemberIds ?? []),
    ]);
    if (
      unauthorizedTransactionalAuthors(authorIds, {
        actorMemberId: actor.memberId,
        currentAuthorIds: [],
        partyMemberIds: [
          ...sourceAuthorIds,
          document.proponentMemberId,
          ...document.coProponentMemberIds,
        ],
        executiveIds: body.authorMemberIds?.length
          ? await loadExecutiveMemberIds(db)
          : undefined,
      }).length > 0
    ) {
      fail(
        403,
        "Solo las partes de la transaccional pueden figurar como autoras",
      );
    }
  }
  await assertMembers(authorIds, false);
  const mainAuthorId = mainAuthorOrFail(
    pickMainAuthor(authorIds, body.mainAuthorMemberId),
  );

  const sourceMainAuthors = sources.map(loadedMainAuthor);
  const parties = buildAcceptanceParties(
    await originalMainAuthors(document.id, sources),
    actor.memberId,
  );
  const allAccepted = parties.every((party) => party.accepted);
  const submit = body.submit ?? true;
  // Proposed by the Mesa in session: validated, admitted and published at
  // once. Proposed by a member: presented, it waits for the main authors
  // ("pending_authors") and then for the Secretaría ("pending_validation").
  const instant = submit && moderate;
  const awaitingAuthors = submit && !instant && !allAccepted;
  const base = await loadBaseBlocks(document);

  const id = await db.transaction(async (tx) => {
    await lockDocument(tx, document.id);
    // The sources may have been decided since they were read. The other
    // transactionals over them are locked in the same pass: the Mesa's may
    // replace the sources at once and close those.
    const competitors = instant
      ? await findCompetitors(tx, document.id, null, body.sourceIds)
      : { sourceMap: new Map<string, string[]>(), ids: [] };
    const lockedSources = await lockOpenSources(
      tx,
      document.id,
      body.sourceIds,
      competitors.ids,
      true,
    );
    // The parties are the main authors read before the lock; the Secretaría
    // may have corrected one since (changeAmendmentAuthors, which takes the
    // same lock and would not have seen this transactional).
    const lockedMainAuthors = new Map(
      (
        await findAmendments(
          tx,
          and(
            eq(amendments.documentId, document.id),
            inArray(amendments.id, body.sourceIds),
          ),
        )
      ).map((source) => [source.id, loadedMainAuthor(source)]),
    );
    if (
      sources.some(
        (source, index) =>
          lockedMainAuthors.get(source.id) !== sourceMainAuthors[index],
      )
    ) {
      fail(
        409,
        "Ha cambiado quién presenta alguna de las enmiendas. Recarga la página",
        STALE_WRITE_DATA,
      );
    }
    const { ops, errors } = prepareAmendmentOps({
      ops: body.ops,
      base,
      takenIds: await otherInsertedIds(tx, document.id),
      newId: cuid,
    });
    assertValidOps(errors);
    // Images it inserts are this document's own.
    await assertOpImagesBelong(document.id, ops);

    const meta: StoredAmendmentMeta = {
      ...(mainAuthorId ? { presentingMemberId: mainAuthorId } : {}),
      // Who presented it, when a member does (never the Mesa in session).
      ...(submit && !instant && actor.memberId
        ? { proposerMemberId: actor.memberId }
        : {}),
    };
    const [row] = await tx
      .insert(amendments)
      .values({
        documentId: document.id,
        baseVersionId: document.baseVersionId!,
        kind: "transactional",
        status: submit ? "submitted" : "draft",
        ...instantReview(instant, actor, now),
        late: false,
        ops,
        meta,
        justification: body.justification,
        positionKey: amendmentSortKey(ops, base),
        createdByUserId: actor.user.id,
        submittedByUserId: submit ? actor.user.id : null,
        submittedAt: submit ? now : null,
      })
      .returning({ id: amendments.id });
    const amendmentId = row!.id;
    // Its "T n" comes when it is presented (numberAmendments); a draft has
    // none until then.
    const code = submit
      ? ((await numberAmendments(tx, document.id, [amendmentId])).get(
          amendmentId,
        ) ?? null)
      : null;

    if (authorIds.length > 0) {
      await tx
        .insert(amendmentAuthors)
        .values(authorIds.map((memberId) => ({ amendmentId, memberId })));
    }
    await tx.insert(amendmentSources).values(
      body.sourceIds.map((sourceId) => ({
        transactionalId: amendmentId,
        sourceId,
      })),
    );
    if (parties.length > 0) {
      await tx.insert(amendmentAcceptances).values(
        parties.map((party) => ({
          amendmentId,
          memberId: party.memberId,
          role: party.role,
          decision: party.accepted
            ? ("accepted" as const)
            : ("pending" as const),
          decidedAt: party.accepted ? now : null,
          recordedByUserId: party.accepted ? actor.user.id : null,
        })),
      );
    }
    if (submit) {
      await tx
        .insert(amendmentPositions)
        .values({ amendmentId, position: "pending" })
        .onConflictDoNothing();
    }

    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: document.id,
      entityType: "amendment",
      entityId: amendmentId,
      type: "amendment_created",
      payload: {
        kind: "transactional",
        code,
        sourceIds: body.sourceIds,
        authorMemberIds: authorIds,
        mainAuthorId,
      },
      actor,
    });
    if (submit) {
      await recordEvent(tx, {
        assemblyId: ctx.assembly.id,
        documentId: document.id,
        entityType: "amendment",
        entityId: amendmentId,
        type: "amendment_submitted",
        payload: {
          code,
          late: false,
          admission: instant ? "admitted" : "pending",
          ...(awaitingAuthors ? { awaitsAuthors: true } : {}),
        },
        actor,
      });
    }
    if (instant) {
      await recordEvent(tx, {
        assemblyId: ctx.assembly.id,
        documentId: document.id,
        entityType: "amendment",
        entityId: amendmentId,
        type: "amendment_validated",
        payload: { publish: true, admission: "admitted", method: "mesa" },
        actor,
      });
      // Nobody else to ask: it replaces its sources at once.
      if (allAccepted) {
        await replaceSources(tx, {
          assemblyId: ctx.assembly.id,
          documentId: document.id,
          actor,
          now,
          transactional: { id: amendmentId, code },
          sources: body.sourceIds.map((sourceId) =>
            lockedSources.get(sourceId)!,
          ),
          competitors: lockedCompetitors(competitors, lockedSources.values()),
        });
      }
    }
    return amendmentId;
  });

  return amendmentDto(ctx, id);
}

// Acceptance -----------------------------------------------------------------

/**
 * A party of a transactional (the main author of one of the amendments it
 * would replace) accepts or rejects it, or the Mesa records the answer it
 * gave in the room (`memberId`). The party is found by member.
 * - A party answers once (409 afterwards); the Mesa can correct an answer
 *   until the transactional replaced its sources, after which the answers
 *   are final.
 * - Any rejection closes it (withdrawn; who rejected it is in its
 *   acceptances and in the amendment_withdrawn event, never in the outcome
 *   note, which clients show as written): the originals carry on.
 * - Accepting needs every amendment it groups still open (409 otherwise):
 *   once one is decided or replaced by another transactional it can no
 *   longer go through.
 * - The last acceptance of a transactional already validated (the Mesa's,
 *   presented in session) makes it replace its sources (replaceSources).
 * Locks: document (share), the transactional, its sources and the other
 * transactionals over them in id order, then its acceptance rows; the
 * answers are read again under those locks, so two parties answering at
 * once both see the other's answer.
 */
export async function recordAmendmentAcceptance(
  ctx: AmendmentContext,
  body: AcceptanceBody,
): Promise<AmendmentDto> {
  const { actor, amendment, document, now } = ctx;
  if (amendment.kind !== "transactional") {
    fail(409, "Solo las transaccionales necesitan aceptación");
  }
  if (amendment.status !== "submitted") {
    fail(
      409,
      amendment.status === "draft"
        ? "La transaccional todavía no se ha presentado"
        : "La transaccional ya está decidida",
    );
  }
  assertNotFinal(ctx);

  const moderate = canModerate(actor);
  const memberId = body.memberId ?? actor.memberId;
  if (!memberId) fail(403, UNLINKED_ACCOUNT_MESSAGE);
  if (memberId !== actor.memberId && !moderate) {
    fail(403, "Solo la Mesa puede registrar la respuesta de otra parte");
  }
  const party = partiesOf(amendment).find(
    (acceptance) => acceptance.memberId === memberId,
  );
  if (!party) {
    fail(
      404,
      "Ese miembro no es autor principal de ninguna de las enmiendas que sustituye",
    );
  }
  if (party.decision !== "pending" && !moderate)
    fail(409, "Esta parte ya ha respondido");
  const sourceIds = amendment.sources.map((source) => source.sourceId);

  await db.transaction(async (tx) => {
    await lockDocument(tx, document.id, "share");
    // The transactional, its sources and the other transactionals over
    // them (which its replacing them closes), in one ordered pass.
    const competitors = await findCompetitors(
      tx,
      document.id,
      amendment.id,
      sourceIds,
    );
    const locked = await lockAmendments(tx, document.id, [
      amendment.id,
      ...sourceIds,
      ...competitors.ids,
    ]);
    const current = locked.find((row) => row.id === amendment.id);
    if (!current || current.status !== "submitted") {
      fail(409, "La transaccional ya está decidida");
    }
    const parties = (
      await lockParties(tx, [amendment.id], "no key update")
    ).filter((row) => row.role === "author");
    // Once it replaced what it groups, the originals are gone: the answers
    // that made it happen cannot change any more.
    if (
      current.validatedAt !== null &&
      authorsApproval({ kind: "transactional", acceptances: parties }) ===
        "accepted"
    ) {
      fail(
        409,
        "Esta transaccional ya sustituye a las enmiendas que agrupa: las respuestas ya no se pueden cambiar",
      );
    }
    const row = parties.find((item) => item.memberId === memberId);
    if (!row)
      fail(
        409,
        "Las respuestas han cambiado. Recarga la página",
        STALE_WRITE_DATA,
      );
    if (row.decision !== "pending" && !moderate)
      fail(409, "Esta parte ya ha respondido");
    // Accepting only makes sense while what it groups is still open: one of
    // them decided, or replaced by another transactional, means it can no
    // longer go through. Rejecting it is always possible.
    const sources = locked.filter((item) => sourceIds.includes(item.id));
    if (
      body.decision === "accepted" &&
      (sources.length !== sourceIds.length || !sourcesAreOpen(sources))
    ) {
      fail(409, CLOSED_SOURCES_MESSAGE);
    }

    await tx
      .update(amendmentAcceptances)
      .set({
        decision: body.decision,
        decidedAt: now,
        recordedByUserId: actor.user.id,
      })
      .where(eq(amendmentAcceptances.id, row.id));
    const base = {
      assemblyId: ctx.assembly.id,
      documentId: document.id,
      entityType: "amendment" as const,
      entityId: amendment.id,
      actor,
    };
    await recordEvent(tx, {
      ...base,
      type: "acceptance_recorded",
      payload: {
        memberId,
        role: row.role,
        decision: body.decision,
        ...(memberId !== actor.memberId
          ? { recordedForMemberId: memberId }
          : {}),
      },
    });

    const after = authorsApproval({
      kind: "transactional",
      acceptances: parties.map((item) =>
        item.id === row.id ? { ...item, decision: body.decision } : item,
      ),
    });
    if (after === "rejected") {
      // Any rejection closes it: the originals carry on.
      // Who rejected it is in its acceptances and in the event: the
      // outcome note stays for the Mesa's own words.
      const updated = await tx
        .update(amendments)
        .set({ status: "withdrawn", decidedAt: now, outcomeNote: null })
        .where(
          and(
            eq(amendments.id, amendment.id),
            eq(amendments.status, "submitted"),
          ),
        )
        .returning({ id: amendments.id });
      if (updated.length === 0) fail(409, "La transaccional ya está decidida");
      await recordEvent(tx, {
        ...base,
        type: "amendment_withdrawn",
        payload: { by: "author_rejection", memberId },
      });
    } else if (after === "accepted" && current.validatedAt !== null) {
      await replaceSources(tx, {
        assemblyId: ctx.assembly.id,
        documentId: document.id,
        actor,
        now,
        transactional: { id: amendment.id, code: amendment.code },
        sources,
        competitors: lockedCompetitors(competitors, locked),
      });
    }
  });

  return amendmentDto(ctx, amendment.id);
}

// Inclusions in a transactional (revisions) ----------------------------------

// The statuses of an inclusion still waiting for someone are
// OPEN_REVISION_STATUSES (shared/constants/domain.ts, ARQ-28).

type RevisionRow = typeof transactionalRevisions.$inferSelect;

/**
 * Where an inclusion goes once every party answered: any rejection leaves
 * the transactional as it was (`rejected`); all accepted, the Mesa's or the
 * Secretaría's is applied at once (`apply`), a member's waits for the
 * Secretaría (`validation`); otherwise it keeps waiting (`wait`).
 */
export function revisionAfterAnswers(
  decisions: readonly AcceptanceDecision[],
  staffProposed: boolean,
): "rejected" | "apply" | "validation" | "wait" {
  if (decisions.includes("rejected")) return "rejected";
  if (decisions.some((decision) => decision === "pending")) return "wait";
  return staffProposed ? "apply" : "validation";
}

function lockRevision(tx: Tx, transactionalId: string, revisionId: string) {
  return tx
    .select()
    .from(transactionalRevisions)
    .where(
      and(
        eq(transactionalRevisions.id, revisionId),
        eq(transactionalRevisions.transactionalId, transactionalId),
      ),
    )
    .for("update");
}

function lockRevisionParties(tx: Tx, revisionId: string) {
  return tx
    .select()
    .from(transactionalRevisionAcceptances)
    .where(eq(transactionalRevisionAcceptances.revisionId, revisionId))
    .orderBy(asc(transactionalRevisionAcceptances.id))
    .for("no key update");
}

/**
 * The transactional, its parents (current and added) and the other
 * transactionals over them, in one ordered pass, after the document lock;
 * then its acceptances. What applying an inclusion needs locked.
 */
async function lockForRevision(
  tx: Tx,
  ctx: AmendmentContext,
  addedSourceIds: readonly string[],
) {
  const { amendment, document } = ctx;
  await lockDocument(tx, document.id, "share");
  const parentIds = unique([
    ...amendment.sources.map((source) => source.sourceId),
    ...addedSourceIds,
  ]);
  const competitors = await findCompetitors(
    tx,
    document.id,
    amendment.id,
    parentIds,
  );
  const locked = await lockAmendments(tx, document.id, [
    amendment.id,
    ...parentIds,
    ...competitors.ids,
  ]);
  const current = locked.find((row) => row.id === amendment.id);
  if (!current || current.status !== "submitted") {
    fail(409, "La transaccional ya está decidida");
  }
  const parties = (
    await lockParties(tx, [amendment.id], "no key update")
  ).filter((row) => row.role === "author");
  return { competitors, locked, current, parties };
}

/**
 * Applies an inclusion every party accepted: the transactional takes its
 * new text and parents, the main authors it adds become parties (accepted),
 * and, when the transactional is already in force (validated and accepted),
 * it replaces the parents it adds now (replaceSources; a late one awaiting
 * the assembly stays linked, isPendingLateSource).
 */
async function applyRevision(
  tx: Tx,
  ctx: AmendmentContext,
  revision: RevisionRow,
  locks: Awaited<ReturnType<typeof lockForRevision>>,
  revisionParties: { memberId: string }[],
): Promise<void> {
  const { actor, amendment, document, now } = ctx;
  const added = revision.addedSourceIds;
  const addedRows = locks.locked.filter((row) => added.includes(row.id));
  if (addedRows.length !== added.length || !sourcesAreOpen(addedRows)) {
    fail(409, CLOSED_SOURCES_MESSAGE);
  }
  const base = await loadBaseBlocks(document);
  await tx
    .update(amendments)
    .set({
      ops: revision.ops,
      justification: revision.justification,
      positionKey: amendmentSortKey(revision.ops, base),
    })
    .where(eq(amendments.id, amendment.id));
  if (added.length > 0) {
    await tx
      .insert(amendmentSources)
      .values(
        added.map((sourceId) => ({ transactionalId: amendment.id, sourceId })),
      )
      .onConflictDoNothing();
  }
  const known = new Set(locks.parties.map((party) => party.memberId));
  const joining = revisionParties.filter((party) => !known.has(party.memberId));
  if (joining.length > 0) {
    await tx.insert(amendmentAcceptances).values(
      joining.map((party) => ({
        amendmentId: amendment.id,
        memberId: party.memberId,
        role: "author" as const,
        decision: "accepted" as const,
        decidedAt: now,
        recordedByUserId: actor.user.id,
      })),
    );
  }
  const inForce =
    locks.current.validatedAt !== null &&
    authorsApproval({
      kind: "transactional",
      acceptances: locks.parties,
    }) === "accepted";
  if (inForce && addedRows.length > 0) {
    await replaceSources(tx, {
      assemblyId: ctx.assembly.id,
      documentId: document.id,
      actor,
      now,
      transactional: { id: amendment.id, code: amendment.code },
      sources: addedRows,
      competitors: lockedCompetitors(locks.competitors, locks.locked),
    });
  }
  await tx
    .update(transactionalRevisions)
    .set({ status: "applied", decidedAt: now })
    .where(eq(transactionalRevisions.id, revision.id));
  await recordEvent(tx, {
    assemblyId: ctx.assembly.id,
    documentId: document.id,
    entityType: "amendment",
    entityId: amendment.id,
    type: "transactional_revision_applied",
    payload: {
      revisionId: revision.id,
      addedSourceIds: added,
      addedCodes: addedRows.map((row) => row.code),
    },
    actor,
  });
}

/**
 * Settles an inclusion after an answer or its proposal: rejected, applied,
 * or on to the Secretaría, as revisionAfterAnswers says.
 * `recordedForMemberId`: the answer that settles it was recorded by the
 * Mesa for that party, from the console; a transactional_revision_ready
 * says so, so the Mesa's notices leave it out (news.ts, mesaNewsKind).
 */
async function settleRevision(
  tx: Tx,
  ctx: AmendmentContext,
  revision: RevisionRow,
  locks: Awaited<ReturnType<typeof lockForRevision>>,
  parties: { memberId: string; decision: AcceptanceDecision }[],
  recordedForMemberId: string | null = null,
): Promise<void> {
  const next = revisionAfterAnswers(
    parties.map((party) => party.decision),
    revision.staffProposed,
  );
  const base = {
    assemblyId: ctx.assembly.id,
    documentId: ctx.document.id,
    entityType: "amendment" as const,
    entityId: ctx.amendment.id,
    actor: ctx.actor,
  };
  if (next === "rejected") {
    await tx
      .update(transactionalRevisions)
      .set({ status: "rejected", decidedAt: ctx.now })
      .where(eq(transactionalRevisions.id, revision.id));
    await recordEvent(tx, {
      ...base,
      type: "transactional_revision_rejected",
      payload: { revisionId: revision.id },
    });
  } else if (next === "apply") {
    await applyRevision(tx, ctx, revision, locks, parties);
  } else if (next === "validation" && revision.status === "pending_parties") {
    await tx
      .update(transactionalRevisions)
      .set({ status: "pending_validation" })
      .where(eq(transactionalRevisions.id, revision.id));
    await recordEvent(tx, {
      ...base,
      type: "transactional_revision_ready",
      payload: {
        revisionId: revision.id,
        ...(recordedForMemberId ? { recordedForMemberId } : {}),
      },
    });
  }
}

/**
 * Proposes including amendments in an existing transactional, with its new
 * text (user's decision of 2026-11-19). Every party of the new version (the
 * main authors of its parents, old and added) answers it; the proposer's
 * member is accepted from the start. Until it is applied the transactional
 * stays as it is.
 */
export async function proposeTransactionalRevision(
  ctx: AmendmentContext,
  body: TransactionalRevisionBody,
): Promise<AmendmentDto> {
  const { actor, amendment, document, now } = ctx;
  if (amendment.kind !== "transactional") {
    fail(409, "Solo se pueden incluir enmiendas en una transaccional");
  }
  if (amendment.status !== "submitted") {
    fail(409, "La transaccional ya está decidida");
  }
  assertAmendable(ctx);
  const moderate = canModerate(actor);
  const review = canReviewAmendments(actor);
  const mainAuthor = loadedMainAuthor(amendment);
  if (
    !canReviseTransactional({
      moderate,
      review,
      actsForMainAuthor: !!mainAuthor && actsFor(actor, [mainAuthor]),
    })
  ) {
    fail(403, "No tienes permiso para incluir enmiendas en esta transaccional");
  }
  const currentIds = amendment.sources.map((source) => source.sourceId);
  const added = unique(body.addSourceIds).filter(
    (id) => id !== amendment.id && !currentIds.includes(id),
  );
  if (added.length === 0) {
    fail(422, "Elige al menos una enmienda que todavía no agrupe");
  }
  const [addedRows, currentRows] = await Promise.all([
    findAmendments(
      db,
      and(
        eq(amendments.documentId, document.id),
        inArray(amendments.id, added),
      ),
    ),
    currentIds.length > 0
      ? findAmendments(db, inArray(amendments.id, currentIds))
      : Promise.resolve([]),
  ]);
  if (
    addedRows.length !== added.length ||
    !addedRows.every((row) => isVisible(ctx, row))
  ) {
    fail(404, "Enmienda no encontrada");
  }
  const unopen = transactionalSourcesMessage(
    addedRows.map((row) => ({ ...row, authorsApproval: authorsApproval(row) })),
  );
  if (unopen) fail(409, unopen);
  const parties = buildAcceptanceParties(
    await originalMainAuthors(document.id, [...currentRows, ...addedRows]),
    moderate || review ? null : actor.memberId,
  );
  const staffProposed = moderate || review;

  await db.transaction(async (tx) => {
    const locks = await lockForRevision(tx, ctx, added);
    const [open] = await tx
      .select({ id: transactionalRevisions.id })
      .from(transactionalRevisions)
      .where(
        and(
          eq(transactionalRevisions.transactionalId, amendment.id),
          inArray(transactionalRevisions.status, [...OPEN_REVISION_STATUSES]),
        ),
      )
      .for("update");
    if (open) {
      fail(
        409,
        "Ya hay una inclusión pendiente en esta transaccional: espera a que se resuelva o retírala",
      );
    }
    const addedLocked = locks.locked.filter((row) => added.includes(row.id));
    if (addedLocked.length !== added.length || !sourcesAreOpen(addedLocked)) {
      fail(409, CLOSED_SOURCES_MESSAGE);
    }
    const base = await loadBaseBlocks(document);
    const { ops, errors } = prepareAmendmentOps({
      ops: body.ops,
      base,
      takenIds: await otherInsertedIds(tx, document.id, amendment.id),
      newId: cuid,
    });
    assertValidOps(errors);
    await assertOpImagesBelong(document.id, ops);

    const [revision] = await tx
      .insert(transactionalRevisions)
      .values({
        transactionalId: amendment.id,
        proposedByUserId: actor.user.id,
        proposedAsMemberId: staffProposed ? null : actor.memberId,
        staffProposed,
        addedSourceIds: added,
        ops,
        justification: body.justification,
      })
      .returning();
    const rows = parties.map((party) => ({
      revisionId: revision!.id,
      memberId: party.memberId,
      decision: party.accepted ? ("accepted" as const) : ("pending" as const),
      decidedAt: party.accepted ? now : null,
      recordedByUserId: party.accepted ? actor.user.id : null,
    }));
    if (rows.length > 0) {
      await tx.insert(transactionalRevisionAcceptances).values(rows);
    }
    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: document.id,
      entityType: "amendment",
      entityId: amendment.id,
      type: "transactional_revision_proposed",
      payload: {
        revisionId: revision!.id,
        addedSourceIds: added,
        addedCodes: addedLocked.map((row) => row.code),
        // For the notices only (rules.ts): never an activity key.
        pendingMemberIds: rows
          .filter((row) => row.decision === "pending")
          .map((row) => row.memberId),
      },
      actor,
    });
    await settleRevision(tx, ctx, revision!, locks, rows);
  });

  return amendmentDto(ctx, amendment.id);
}

/**
 * A party answers an inclusion, or the Mesa records the answer it gave in
 * the room (`memberId`), as recordAmendmentAcceptance does for the
 * transactional itself. Any rejection leaves the transactional as it was.
 */
export async function answerTransactionalRevision(
  ctx: AmendmentContext,
  revisionId: string,
  body: AcceptanceBody,
): Promise<AmendmentDto> {
  const { actor, amendment, now } = ctx;
  assertNotFinal(ctx);
  const moderate = canModerate(actor);
  const memberId = body.memberId ?? actor.memberId;
  if (!memberId) fail(403, UNLINKED_ACCOUNT_MESSAGE);
  if (memberId !== actor.memberId && !moderate) {
    fail(403, "Solo la Mesa puede registrar la respuesta de otra parte");
  }

  await db.transaction(async (tx) => {
    const [revision] = await lockRevision(tx, amendment.id, revisionId);
    if (!revision) fail(404, "Inclusión no encontrada");
    if (revision.status !== "pending_parties") {
      fail(409, "Esta inclusión ya no espera respuestas");
    }
    const locks = await lockForRevision(tx, ctx, revision.addedSourceIds);
    const parties = await lockRevisionParties(tx, revision.id);
    const row = parties.find((party) => party.memberId === memberId);
    if (!row) fail(404, "Ese miembro no tiene que responder a esta inclusión");
    if (row.decision !== "pending" && !moderate) {
      fail(409, "Esta parte ya ha respondido");
    }
    await tx
      .update(transactionalRevisionAcceptances)
      .set({
        decision: body.decision,
        decidedAt: now,
        recordedByUserId: actor.user.id,
      })
      .where(eq(transactionalRevisionAcceptances.id, row.id));
    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: ctx.document.id,
      entityType: "amendment",
      entityId: amendment.id,
      type: "transactional_revision_answered",
      payload: {
        revisionId: revision.id,
        memberId,
        decision: body.decision,
        ...(memberId !== actor.memberId
          ? { recordedForMemberId: memberId }
          : {}),
      },
      actor,
    });
    await settleRevision(
      tx,
      ctx,
      revision,
      locks,
      parties.map((party) =>
        party.id === row.id ? { ...party, decision: body.decision } : party,
      ),
      memberId !== actor.memberId ? memberId : null,
    );
  });

  return amendmentDto(ctx, amendment.id);
}

/**
 * The Secretaría validates an inclusion a member proposed and every party
 * accepted: it is applied (applyRevision).
 */
export async function validateTransactionalRevision(
  ctx: AmendmentContext,
  revisionId: string,
): Promise<AmendmentDto> {
  const { actor, amendment } = ctx;
  if (!canReviewAmendments(actor)) {
    fail(403, "No tienes permiso para validar inclusiones");
  }
  assertNotFinal(ctx);
  await db.transaction(async (tx) => {
    const [revision] = await lockRevision(tx, amendment.id, revisionId);
    if (!revision) fail(404, "Inclusión no encontrada");
    if (revision.status !== "pending_validation") {
      fail(409, "Esta inclusión no está esperando la validación");
    }
    const locks = await lockForRevision(tx, ctx, revision.addedSourceIds);
    const parties = await lockRevisionParties(tx, revision.id);
    await applyRevision(tx, ctx, revision, locks, parties);
  });
  return amendmentDto(ctx, amendment.id);
}

/**
 * Whoever proposed an inclusion, the Mesa or the Secretaría withdraws it
 * while it is open: the transactional stays as it is.
 */
export async function cancelTransactionalRevision(
  ctx: AmendmentContext,
  revisionId: string,
): Promise<AmendmentDto> {
  const { actor, amendment, now } = ctx;
  await db.transaction(async (tx) => {
    const [revision] = await lockRevision(tx, amendment.id, revisionId);
    if (!revision) fail(404, "Inclusión no encontrada");
    if (
      !(OPEN_REVISION_STATUSES as readonly string[]).includes(revision.status)
    ) {
      fail(409, "Esta inclusión ya está resuelta");
    }
    if (
      revision.proposedByUserId !== actor.user.id &&
      !canModerate(actor) &&
      !canReviewAmendments(actor)
    ) {
      fail(
        403,
        "Solo quien la propuso, la Mesa o la Secretaría pueden retirarla",
      );
    }
    await tx
      .update(transactionalRevisions)
      .set({ status: "cancelled", decidedAt: now })
      .where(eq(transactionalRevisions.id, revision.id));
    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: ctx.document.id,
      entityType: "amendment",
      entityId: amendment.id,
      type: "transactional_revision_cancelled",
      payload: { revisionId: revision.id },
      actor,
    });
  });
  return amendmentDto(ctx, amendment.id);
}
