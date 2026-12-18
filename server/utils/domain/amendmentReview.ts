import { fail } from "../core/http";
import { and, desc, eq, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { db } from "../../db";
import type { Executor } from "../../db/types";
import {
  amendmentAuthors,
  amendmentPositions,
  amendmentSources,
  amendments,
  decisions,
  events,
  liveState,
} from "../../db/schema";
import { cuid } from "../../db/schema/common";
import type { AdmissionStatus } from "../../../shared/constants/domain";
import type {
  AmendmentAuthorsBody,
  AmendmentDto,
  CorrectionBody,
  UndoValidationBody,
  DocumentAmendmentsDto,
  PublishAmendmentsBody,
  ReclassifyBody,
  ValidateAmendmentsBody,
} from "../../../shared/types/api";
import { authorsChange } from "../../../shared/utils/amendmentAuthors";
import { formatAmendmentCode } from "../../../shared/utils/amendmentCode";
import {
  canReclassifyAmendment,
  reclassifyTarget,
} from "../../../shared/utils/amendmentReclassify";
import {
  buildOptimisticLockCondition,
  STALE_WRITE_DATA,
} from "../optimisticLock";
import { canReviewAmendments, type Actor } from "./actor";
import { shareLockAssembly } from "./documents";
import { recordEvent } from "./events";
import { assertAssemblyOpen } from "./documentRefusals";
import { requireAmendmentBodyMembers } from "./executiveMembers";
import { documentVoted } from "./documentGates";
import {
  admissionOnValidation,
  authorsApproval,
  awaitsAuthors,
  awaitsValidation,
  isAmendmentPublishable,
  numberingToKeep,
  pickMainAuthor,
  publishOnValidation,
  reclassifyIncorporation,
  reclassifyPositionPlan,
  REVIEW_INADMISSION_MESSAGE,
  reviewInadmissionCase,
  validationReopenBlocker,
} from "./reviewState";
import {
  competingTransactionalIds,
  loadSourceMap,
  restoreLockIds,
  transactionalsOverIds,
} from "./transactionalClosure";
import {
  AWAITS_AUTHORS_MESSAGE,
  readMeta,
  sourcesToReplace,
  type StoredAmendmentMeta,
  transactionalsShareSources,
  unique,
} from "./amendmentRules";
import {
  type AmendmentContext,
  assertMembers,
  assertNotFinal,
  type DocumentAmendmentContext,
  loadedMainAuthor,
  mainAuthorOrFail,
} from "./amendmentContext";
import {
  type Competitors,
  lockAmendments,
  lockDocument,
  lockDocumentRow,
  lockedCompetitors,
  lockParties,
} from "./amendmentLocks";
import { replaceSources, restoreDependents } from "./amendmentClosing";
import { amendmentDto, listDocumentAmendments } from "./amendmentDtos";
import {
  codePrefixOf,
  lockNumbering,
  nextMemberSeq,
  numberAmendments,
} from "./amendmentNumbering";
import {
  acceptProposedTransactionals,
  autoAcceptFormal,
  incorporateOnAdmission,
  latestPositionBy,
  lockPositions,
  recordPosition,
} from "./amendmentPositions";

/**
 * The Secretaría's review of amendments (part of amendments.ts, MAN-11):
 * validation, publication, undoing a validation, corrections, inadmissible
 * on review, reclassification and the authors' change.
 */

// Validation by the Secretaría -------------------------------------------------

function assertReviewer(actor: Actor): void {
  if (!canReviewAmendments(actor)) {
    fail(403, "No tienes permiso para revisar enmiendas");
  }
}

/** Every requested id must name an amendment of this document. */
async function assertDocumentAmendments(
  documentId: string,
  ids: string[],
): Promise<void> {
  const rows = await db
    .select({ id: amendments.id })
    .from(amendments)
    .where(
      and(eq(amendments.documentId, documentId), inArray(amendments.id, ids)),
    );
  if (rows.length !== ids.length) fail(404, "Enmienda no encontrada");
}

/**
 * The Secretaría validates presented amendments in bulk (amendment:review):
 * each one must still be submitted and not validated. An on-time amendment is
 * admitted at the same time; a late one keeps admission "pending" for the
 * Mesa. With `publish` they become visible to everyone at once; otherwise
 * they stay private until POST .../publish. A transactional is validated only
 * once its main authors accepted it, and is always published then
 * (publishOnValidation): it replaces what it groups, which must still be
 * open (replaceSources), and the other transactionals over those amendments
 * lapse. Two transactionals over the same amendment in one batch are
 * refused (409). A formal amendment it publishes is answered by itself
 * (autoAcceptFormal). Locks the document (share), then the amendments,
 * those sources and the other transactionals over them in id order, then
 * the acceptances, then the answers of the formal ones.
 */
export async function validateAmendments(
  ctx: DocumentAmendmentContext,
  body: ValidateAmendmentsBody,
): Promise<DocumentAmendmentsDto> {
  const { actor, document, now } = ctx;
  assertReviewer(actor);
  assertNotFinal(ctx);
  await assertDocumentAmendments(document.id, body.amendmentIds);

  await db.transaction(async (tx) => {
    const { rule } = await lockDocument(tx, document.id, "share");
    const sourceMap = await loadSourceMap(tx, document.id);
    // Both would replace the same amendment: one at a time, and the other
    // one is closed when the first replaces it.
    if (transactionalsShareSources(sourceMap, body.amendmentIds)) {
      fail(
        409,
        "Dos de estas transaccionales agrupan la misma enmienda: valida solo una. La otra se cerrará cuando la primera sustituya a esa enmienda",
      );
    }
    const sourceIds = unique(
      body.amendmentIds.flatMap((id) => sourceMap.get(id) ?? []),
    );
    const competitors: Competitors = {
      sourceMap,
      ids: unique(
        body.amendmentIds.flatMap((id) =>
          competingTransactionalIds(sourceMap, id, sourceMap.get(id) ?? []),
        ),
      ),
    };
    // The transactionals over the amendments themselves, which a formal
    // one's automatic acceptance would close (autoAcceptFormal; none
    // groups an amendment that was never published).
    const overIds = transactionalsOverIds(sourceMap, body.amendmentIds);
    // One ordered pass: the amendments, what the transactionals among them
    // replace and the other transactionals over those.
    const lockedById = new Map(
      (
        await lockAmendments(
          tx,
          document.id,
          unique([
            ...body.amendmentIds,
            ...sourceIds,
            ...competitors.ids,
            ...overIds,
          ]),
        )
      ).map((row) => [row.id, row]),
    );
    // Already locked by this transaction: the values are current.
    const locked = await tx
      .select({
        id: amendments.id,
        kind: amendments.kind,
        code: amendments.code,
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
    // The main authors' answers to a transactional, locked after the
    // amendments ("Row locks"), so a concurrent rejection cannot slip past
    // this check.
    const transactionalIds = locked
      .filter((row) => row.kind === "transactional")
      .map((row) => row.id);
    const partyIds = unique([...transactionalIds, ...overIds]);
    const partyRows =
      partyIds.length > 0 ? await lockParties(tx, partyIds, "share") : [];
    const rows = locked.map((row) => ({
      ...row,
      authorsApproval: authorsApproval({
        kind: row.kind,
        acceptances: partyRows.filter((party) => party.amendmentId === row.id),
      }),
    }));
    if (rows.some(awaitsAuthors)) fail(409, AWAITS_AUTHORS_MESSAGE);
    if (
      rows.length !== body.amendmentIds.length ||
      !rows.every(awaitsValidation)
    ) {
      fail(
        409,
        "Alguien ya ha revisado alguna de estas enmiendas. Recarga la página para ver cómo está",
        STALE_WRITE_DATA,
      );
    }
    // Validating a transactional its main authors accepted makes it replace
    // what it groups, which must still be open.
    const sourcesOf = (id: string) =>
      (sourceMap.get(id) ?? [])
        .map((sourceId) => lockedById.get(sourceId))
        .filter((row) => row !== undefined);
    for (const row of rows) {
      if (row.kind !== "transactional") continue;
      const plan = sourcesToReplace(sourcesOf(row.id));
      if ("message" in plan) fail(409, plan.message);
    }

    // Grouped by what validation leaves: the admission (on time or late)
    // and the publication (a transactional is always published).
    const groups = new Map<
      string,
      { admission: AdmissionStatus; publish: boolean; ids: string[] }
    >();
    for (const row of rows) {
      const admission = admissionOnValidation(row);
      const publish = publishOnValidation(row, body.publish);
      const key = `${admission}:${publish}`;
      const group = groups.get(key) ?? { admission, publish, ids: [] };
      group.ids.push(row.id);
      groups.set(key, group);
    }
    const publishedCodes = new Map<string, string | null>();
    for (const { admission, publish, ids } of groups.values()) {
      const updated = await tx
        .update(amendments)
        .set({
          admission,
          validatedAt: now,
          validatedByUserId: actor.user.id,
          publishedAt: publish ? now : null,
        })
        .where(
          and(
            inArray(amendments.id, ids),
            eq(amendments.status, "submitted"),
            isNull(amendments.validatedAt),
          ),
        )
        .returning({ id: amendments.id });
      if (updated.length !== ids.length) {
        fail(
          409,
          "Las enmiendas han cambiado. Recarga la página",
          STALE_WRITE_DATA,
        );
      }
      // Numbered on presentation; one presented before that rule is numbered now (numberAmendments).
      if (publish) {
        for (const [id, code] of await numberAmendments(tx, document.id, ids)) {
          publishedCodes.set(id, code);
        }
      }
      for (const id of ids) {
        await recordEvent(tx, {
          assemblyId: ctx.assembly.id,
          documentId: document.id,
          entityType: "amendment",
          entityId: id,
          type: "amendment_validated",
          payload: {
            publish,
            admission,
            ...(admission === "admitted" ? { method: "secretaria" } : {}),
          },
          actor,
        });
      }
    }

    for (const row of rows) {
      if (row.kind !== "transactional") continue;
      await replaceSources(tx, {
        assemblyId: ctx.assembly.id,
        documentId: document.id,
        actor,
        now,
        transactional: {
          id: row.id,
          code: publishedCodes.get(row.id) ?? row.code,
        },
        sources: sourcesOf(row.id),
        competitors: lockedCompetitors(competitors, lockedById.values()),
      });
    }
    // A formal amendment answerable now (published, or validated when an
    // office of the CEA presents the document) is answered by itself.
    await autoAcceptFormal(tx, ctx, {
      ids: body.amendmentIds,
      lockedIds: [...lockedById.keys()],
      sourceMap,
      parties: partyRows,
      rule,
      voted: false,
    });
    // A transactional a presenter of the document presented: presenting it
    // was her answer (acceptProposedTransactionals). Its parents and the
    // transactionals over them and over it are locked above.
    await acceptProposedTransactionals(tx, ctx, {
      ids: transactionalIds,
      lockedIds: [...lockedById.keys()],
      sourceMap,
      parties: partyRows,
      rule,
      voted: false,
    });
  });

  return listDocumentAmendments(ctx);
}

/**
 * The Secretaría makes validated amendments visible to everyone who can see
 * the document (amendment:review). Each one must be validated, past draft
 * and not published yet. Publishing only changes who sees the amendment, so
 * it is still allowed after the final vote: an amendment decided before it
 * was published can be shown afterwards. Before it, a formal amendment it
 * makes answerable is answered by itself (autoAcceptFormal). Locks the
 * document (share, voted or not), then the amendments with the
 * transactionals over them, then their acceptances and answers.
 */
export async function publishAmendments(
  ctx: DocumentAmendmentContext,
  body: PublishAmendmentsBody,
): Promise<DocumentAmendmentsDto> {
  const { actor, document, now } = ctx;
  assertReviewer(actor);
  await assertDocumentAmendments(document.id, body.amendmentIds);

  await db.transaction(async (tx) => {
    // Shared, before the amendments ("Row locks"): a final vote waits, and
    // tells whether a formal amendment published now is still answered.
    const documentRow = await lockDocumentRow(tx, document.id, "share");
    const sourceMap = await loadSourceMap(tx, document.id);
    const overIds = transactionalsOverIds(sourceMap, body.amendmentIds);
    const requested = new Set(body.amendmentIds);
    const lockedAll = await lockAmendments(
      tx,
      document.id,
      unique([...body.amendmentIds, ...overIds]),
    );
    const parties =
      overIds.length > 0 ? await lockParties(tx, overIds, "share") : [];
    const locked = lockedAll.filter((row) => requested.has(row.id));
    if (
      locked.length !== body.amendmentIds.length ||
      !locked.every(isAmendmentPublishable)
    ) {
      fail(409, "Alguna enmienda no está validada o ya está publicada");
    }
    const updated = await tx
      .update(amendments)
      .set({ publishedAt: now })
      .where(
        and(
          inArray(amendments.id, body.amendmentIds),
          isNotNull(amendments.validatedAt),
          isNull(amendments.publishedAt),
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
    await numberAmendments(tx, document.id, body.amendmentIds);
    for (const id of body.amendmentIds) {
      await recordEvent(tx, {
        assemblyId: ctx.assembly.id,
        documentId: document.id,
        entityType: "amendment",
        entityId: id,
        type: "amendment_published",
        payload: {},
        actor,
      });
    }
    // A formal amendment answerable now is answered by itself, unless the
    // document was voted.
    await autoAcceptFormal(tx, ctx, {
      ids: body.amendmentIds,
      lockedIds: lockedAll.map((row) => row.id),
      sourceMap,
      parties,
      rule: documentRow.acceptedAmendments,
      voted: documentVoted(documentRow),
    });
  });

  return listDocumentAmendments(ctx);
}

/**
 * What still keeps a validated amendment from going back to review, read
 * under the document lock: the Mesa has it on screen, or a pending
 * transactional builds on it (it builds only on published, admitted
 * amendments; it is closed or turned down first). Null when nothing does.
 */
async function assertValidationReopenable(
  tx: Executor,
  amendmentId: string,
  assemblyId: string,
): Promise<void> {
  // Under shareLockAssembly: PUT .../live-state (lockAssembly) waits, so
  // the projection never points at it once it stops being public.
  const [live] = await tx
    .select({
      amendmentId: liveState.amendmentId,
      amendmentBloc: liveState.amendmentBloc,
    })
    .from(liveState)
    .where(eq(liveState.assemblyId, assemblyId));
  // On its own or in the bloc on screen (user's decision of 2026-11-19).
  if (
    live?.amendmentId === amendmentId ||
    (live?.amendmentBloc ?? []).includes(amendmentId)
  ) {
    fail(409, "La Mesa la tiene en pantalla: quítala de la proyección antes", {
      messageKey: "amendment.validationUndo.errors.onScreen",
    });
  }
  // A transactional over it, whatever its state: one pending would build on
  // something no longer public, and one closed could come back over a text
  // that changed (transactionalsToRestore). Transactionals are created only
  // under the document lock NO KEY UPDATE, which waits for this share lock.
  const [grouped] = await tx
    .select({ id: amendmentSources.transactionalId })
    .from(amendmentSources)
    .where(eq(amendmentSources.sourceId, amendmentId))
    .limit(1);
  if (grouped) {
    fail(409, "Una transaccional la agrupa: ya no puede volver a revisión", {
      messageKey: "amendment.validationUndo.errors.transactional",
    });
  }
}

/** The presenter answers it again: back to pending, under the row lock. */
async function resetPosition(
  tx: Executor,
  amendmentId: string,
): Promise<boolean> {
  const reset = await tx
    .update(amendmentPositions)
    .set({ position: "pending", comment: null, decidedByUserId: null })
    .where(
      and(
        eq(amendmentPositions.amendmentId, amendmentId),
        ne(amendmentPositions.position, "pending"),
      ),
    )
    .returning({ amendmentId: amendmentPositions.amendmentId });
  return reset.length > 0;
}

/**
 * Takes back the validation of an amendment (validationReopenBlocker): it
 * stops being validated, published and admitted, so only its authors, the
 * Secretaría and the Mesa read it again, and the Secretaría has it to
 * review (amendment:review). `publishedAt` goes too, since nothing that is
 * not validated is public. The presenter's answer goes back to pending: it
 * answers once the amendment is public again, and an earlier acceptance
 * would otherwise skip the "incorporate" rule. Records
 * amendment_validation_undone with whether it was public and whether the
 * answer was reset. Optimistic lock on the amendment.
 */
export async function undoAmendmentValidation(
  ctx: AmendmentContext,
  body: UndoValidationBody,
): Promise<AmendmentDto> {
  const { actor, amendment } = ctx;
  assertReviewer(actor);
  assertNotFinal(ctx);
  assertAssemblyOpen(ctx.assembly.status);
  const blocker = validationReopenBlocker(amendment);
  if (blocker) fail(409, blocker);

  await db.transaction(async (tx) => {
    await shareLockAssembly(tx, ctx.assembly.id);
    await lockDocument(tx, ctx.document.id, "share");
    await assertValidationReopenable(tx, amendment.id, ctx.assembly.id);
    const updated = await tx
      .update(amendments)
      .set({
        validatedAt: null,
        validatedByUserId: null,
        publishedAt: null,
        admission: "pending",
      })
      .where(
        and(
          eq(amendments.id, amendment.id),
          eq(amendments.status, "submitted"),
          isNotNull(amendments.validatedAt),
          buildOptimisticLockCondition(amendments.updatedAt, body.updatedAt),
        ),
      )
      .returning({ id: amendments.id });
    if (updated.length === 0)
      fail(409, "La enmienda ha cambiado. Recarga la página", STALE_WRITE_DATA);
    const positionReset = await resetPosition(tx, amendment.id);
    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: ctx.document.id,
      entityType: "amendment",
      entityId: amendment.id,
      type: "amendment_validation_undone",
      payload: {
        published: amendment.publishedAt !== null,
        ...(positionReset ? { positionReset: true } : {}),
      },
      actor,
    });
  });

  return amendmentDto(ctx, amendment.id);
}

/**
 * The Secretaría sends a presented amendment back to its authors
 * (amendment:review), with a note saying why it cannot go as it is: one it
 * has not validated yet, or one it validated, published or not, that is
 * still undecided (validationReopenBlocker). It returns to draft, keeps its
 * number, code and timing (see submitAmendment) and shows the note to its
 * authors until they present it again; they may also leave it, and a
 * draft never counts. A validated one also stops being validated,
 * published and admitted, and the presenter's answer goes back to
 * pending: the text may change. Optimistic lock on the amendment.
 */
export async function requestAmendmentCorrection(
  ctx: AmendmentContext,
  body: CorrectionBody,
): Promise<AmendmentDto> {
  const { actor, amendment, now } = ctx;
  assertReviewer(actor);
  const review = { ...amendment, authorsApproval: authorsApproval(amendment) };
  if (awaitsAuthors(review)) fail(409, AWAITS_AUTHORS_MESSAGE);
  const validated = amendment.validatedAt !== null;
  if (validated) {
    const blocker = validationReopenBlocker(amendment);
    if (blocker) fail(409, blocker);
    assertAssemblyOpen(ctx.assembly.status);
  } else if (!awaitsValidation(review)) {
    fail(
      409,
      "Solo se puede pedir una corrección de una enmienda presentada y sin decidir",
    );
  }
  assertNotFinal(ctx);

  await db.transaction(async (tx) => {
    if (validated) await shareLockAssembly(tx, ctx.assembly.id);
    await lockDocument(tx, ctx.document.id, "share");
    if (validated) {
      await assertValidationReopenable(tx, amendment.id, ctx.assembly.id);
    }
    const updated = await tx
      .update(amendments)
      .set({
        status: "draft",
        submittedAt: null,
        submittedByUserId: null,
        correctionNote: body.note,
        correctionRequestedAt: now,
        validatedAt: null,
        validatedByUserId: null,
        publishedAt: null,
        admission: "pending",
      })
      .where(
        and(
          eq(amendments.id, amendment.id),
          eq(amendments.status, "submitted"),
          validated
            ? isNotNull(amendments.validatedAt)
            : isNull(amendments.validatedAt),
          buildOptimisticLockCondition(amendments.updatedAt, body.updatedAt),
        ),
      )
      .returning({ id: amendments.id });
    if (updated.length === 0)
      fail(409, "La enmienda ha cambiado. Recarga la página", STALE_WRITE_DATA);
    // The text may change: the presenter answers it again once it is
    // back. Read under the row lock the update took, so an answer recorded
    // meanwhile is reset too.
    const positionReset = validated
      ? await resetPosition(tx, amendment.id)
      : false;
    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: ctx.document.id,
      entityType: "amendment",
      entityId: amendment.id,
      type: "amendment_correction_requested",
      payload: {
        note: body.note,
        ...(validated
          ? {
              afterValidation: true,
              published: amendment.publishedAt !== null,
            }
          : {}),
        ...(positionReset ? { positionReset: true } : {}),
      },
      actor,
    });
  });

  return amendmentDto(ctx, amendment.id);
}

/**
 * The Secretaría declares an amendment not admitted while reviewing it,
 * when it cannot be corrected (user's decision of 2026-11-19: «¿Puede
 * corregirla?» «No», POST .../correction with `correctable: false`):
 * one waiting for its check, one it validated that can still go back to
 * review (not a late one: the assembly decides on those once validated), or
 * a draft it already sent back for a correction (reviewInadmissionCase).
 * It becomes `inadmissible` (status and admission), decided now, with the
 * note as its outcome note, which its authors read and, if it was public,
 * everyone who sees it. A `decisions` row records it (kind "inadmission",
 * method "secretaria"), and amendment_inadmissible says it came from the
 * review (`onReview`) with the note, so the email and the news say it
 * cannot be corrected. Its validation and publication stay as they were:
 * one never validated stays private and leaves the inbox. A returned draft
 * gets back the presentation its correction cleared (submittedAt and who
 * sent it, from its latest amendment_submitted), so a later readmission by
 * the Mesa has one. One validated has the presenter's answer reset, as a
 * correction does. The Mesa may readmit it (POST .../admission). Same locks
 * as requestAmendmentCorrection, and the optimistic lock on the amendment.
 */
export async function declareInadmissibleOnReview(
  ctx: AmendmentContext,
  body: CorrectionBody,
): Promise<AmendmentDto> {
  // Optional when it cannot be corrected (user's decision of 2026-11-20).
  const note = body.note.trim() || null;
  const { actor, amendment, now } = ctx;
  assertReviewer(actor);
  assertNotFinal(ctx);
  const footing = reviewInadmissionCase({
    ...amendment,
    authorsApproval: authorsApproval(amendment),
  });
  if (!footing) fail(409, REVIEW_INADMISSION_MESSAGE);
  const validated = footing === "validated";
  if (validated) assertAssemblyOpen(ctx.assembly.status);

  await db.transaction(async (tx) => {
    if (validated) await shareLockAssembly(tx, ctx.assembly.id);
    await lockDocument(tx, ctx.document.id, "share");
    if (validated) {
      await assertValidationReopenable(tx, amendment.id, ctx.assembly.id);
    }
    // A returned draft: its presentation as the latest one recorded it.
    const [presented] =
      footing === "returned"
        ? await tx
            .select({
              at: events.createdAt,
              userId: events.actorUserId,
            })
            .from(events)
            .where(
              and(
                eq(events.entityType, "amendment"),
                eq(events.entityId, amendment.id),
                eq(events.type, "amendment_submitted"),
              ),
            )
            .orderBy(desc(events.createdAt))
            .limit(1)
        : [];
    const updated = await tx
      .update(amendments)
      .set({
        status: "inadmissible",
        admission: "inadmissible",
        decidedAt: now,
        outcomeNote: note,
        ...(footing === "returned"
          ? {
              submittedAt: presented?.at ?? amendment.correctionRequestedAt,
              submittedByUserId: presented?.userId ?? null,
            }
          : {}),
      })
      .where(
        and(
          eq(amendments.id, amendment.id),
          footing === "returned"
            ? and(
                eq(amendments.status, "draft"),
                isNotNull(amendments.correctionRequestedAt),
              )
            : eq(amendments.status, "submitted"),
          validated
            ? isNotNull(amendments.validatedAt)
            : isNull(amendments.validatedAt),
          buildOptimisticLockCondition(amendments.updatedAt, body.updatedAt),
        ),
      )
      .returning({ id: amendments.id });
    if (updated.length === 0)
      fail(409, "La enmienda ha cambiado. Recarga la página", STALE_WRITE_DATA);
    const positionReset = validated
      ? await resetPosition(tx, amendment.id)
      : false;

    const decisionId = cuid();
    await tx.insert(decisions).values({
      id: decisionId,
      assemblyId: ctx.assembly.id,
      kind: "inadmission",
      method: "secretaria",
      voteId: null,
      subjectIds: [amendment.id],
      note: note,
      decidedByUserId: actor.user.id,
    });
    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: ctx.document.id,
      entityType: "decision",
      entityId: decisionId,
      type: "decision_recorded",
      payload: {
        kind: "inadmission",
        method: "secretaria",
        subjectIds: [amendment.id],
      },
      actor,
    });
    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: ctx.document.id,
      entityType: "amendment",
      entityId: amendment.id,
      type: "amendment_inadmissible",
      payload: {
        decisionId,
        method: "secretaria",
        note: note,
        onReview: true,
        ...(validated
          ? {
              afterValidation: true,
              published: amendment.publishedAt !== null,
            }
          : {}),
        ...(footing === "returned" ? { afterCorrection: true } : {}),
        ...(positionReset ? { positionReset: true } : {}),
      },
      actor,
    });
  });

  return amendmentDto(ctx, amendment.id);
}

/**
 * The Secretaría (amendment:review; the Mesa alone cannot) moves a
 * presented, undecided amendment between "de forma" (`formal`) and the
 * content kind (`partial`): reclassifyTarget. One the main presenter's
 * acceptance incorporated still counts as undecided (canReclassifyAmendment).
 * Nothing else about it changes (operations, number, code, timing, review
 * state), except its answer (reclassifyPositionPlan): made formal while
 * answerable and unanswered, it is accepted by itself; made a content
 * amendment while its answer is still that automatic acceptance, the
 * answer goes back to pending, which reopens it if the acceptance had
 * incorporated it (recordPosition). An answer given by hand stays, and the
 * amendment follows its new kind's rule (reclassifyIncorporation): an
 * acceptance incorporates a formal one, and one made a content amendment
 * under "vote" leaves the text (amendment_reopened, reason "reclassified").
 * Optimistic lock on the amendment; the event carries both kinds. Locks
 * the document (share), then the amendment with the transactionals over
 * it and what they group (restoreLockIds), then their acceptances, then
 * its answer.
 */
export async function reclassifyAmendment(
  ctx: AmendmentContext,
  body: ReclassifyBody,
): Promise<AmendmentDto> {
  const { actor, amendment } = ctx;
  assertReviewer(actor);
  const from = amendment.kind;
  const to = reclassifyTarget(from);
  if (to === null) {
    fail(
      409,
      "Solo se puede cambiar entre enmienda de forma y enmienda de contenido",
    );
  }
  if (body.kind !== to) fail(409, "La enmienda ya es de ese tipo");
  if (!canReclassifyAmendment(amendment, false)) {
    fail(
      409,
      "Solo se puede cambiar el tipo de una enmienda presentada y sin decidir",
    );
  }
  assertNotFinal(ctx);

  await db.transaction(async (tx) => {
    const { rule } = await lockDocument(tx, ctx.document.id, "share");
    const sourceMap = await loadSourceMap(tx, ctx.document.id);
    const locked = await lockAmendments(
      tx,
      ctx.document.id,
      unique([amendment.id, ...restoreLockIds(sourceMap, [amendment.id])]),
    );
    const overIds = transactionalsOverIds(sourceMap, [amendment.id]);
    const parties =
      overIds.length > 0 ? await lockParties(tx, overIds, "share") : [];
    const stored = (await lockPositions(tx, [amendment.id])).get(amendment.id);
    const updated = await tx
      .update(amendments)
      .set({ kind: to })
      .where(
        and(
          eq(amendments.id, amendment.id),
          or(
            eq(amendments.status, "submitted"),
            and(
              eq(amendments.status, "approved"),
              eq(amendments.approvalMethod, "proponent"),
            ),
          ),
          eq(amendments.kind, from),
          buildOptimisticLockCondition(amendments.updatedAt, body.updatedAt),
        ),
      )
      .returning({ id: amendments.id });
    if (updated.length === 0)
      fail(409, "La enmienda ha cambiado. Recarga la página", STALE_WRITE_DATA);
    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: ctx.document.id,
      entityType: "amendment",
      entityId: amendment.id,
      type: "amendment_reclassified",
      payload: { from, to },
      actor,
    });

    const current = locked.find((row) => row.id === amendment.id);
    if (!current)
      fail(409, "La enmienda ha cambiado. Recarga la página", STALE_WRITE_DATA);
    const position = stored?.position ?? null;
    const plan = reclassifyPositionPlan(
      { ...current, presenterSeesValidated: ctx.presenterSeesValidated },
      to,
      position,
      position === "accept"
        ? await latestPositionBy(tx, amendment.id)
        : undefined,
      rule,
    );
    if (plan) {
      await recordPosition(tx, ctx, {
        current: { ...current, kind: to },
        rule,
        position: plan,
        comment: null,
        by: "auto",
        sourceIds: [],
        competitors: { sourceMap, ids: overIds },
        locked,
        parties,
      });
      return;
    }
    // An acceptance given by hand stays, and the amendment follows its new
    // kind's rule (amendmentRule): made formal it goes into the text, made
    // a content amendment under "vote" it leaves it.
    const move = reclassifyIncorporation(current, to, position, rule);
    if (move === "approve") {
      await incorporateOnAdmission(tx, ctx, {
        ids: [amendment.id],
        lockedIds: locked.map((row) => row.id),
        sourceMap,
        rule,
        voted: false,
      });
    } else if (move === "reopen") {
      const reopened = await tx
        .update(amendments)
        .set({
          status: "submitted",
          approvalMethod: null,
          outcomeNote: null,
          decidedAt: null,
        })
        .where(
          and(
            eq(amendments.id, amendment.id),
            eq(amendments.status, "approved"),
            eq(amendments.approvalMethod, "proponent"),
          ),
        )
        .returning({ id: amendments.id });
      if (reopened.length === 0)
        fail(
          409,
          "La enmienda ha cambiado. Recarga la página",
          STALE_WRITE_DATA,
        );
      await recordEvent(tx, {
        assemblyId: ctx.assembly.id,
        documentId: ctx.document.id,
        entityType: "amendment",
        entityId: amendment.id,
        type: "amendment_reopened",
        payload: { previousStatus: "approved", reason: "reclassified" },
        actor,
      });
      // What its incorporation closed comes back.
      await restoreDependents(tx, ctx, sourceMap, locked, parties, [current]);
    }
  });

  return amendmentDto(ctx, amendment.id);
}

/**
 * The Secretaría (amendment:review; the Mesa alone cannot) corrects who
 * presents a presented, undecided amendment or transactional, in case it
 * was presented wrong: the authors and the main author are replaced by the
 * ones the body names (docs/api.md, "Correcting who presents an
 * amendment").
 * - Members added must be active; an executive area is named by its real
 *   id (those who review amendments see the areas).
 * - The number in the document stays. The code follows the main author as
 *   when a corrected draft is presented again (numberingToKeep): kept while
 *   its prefix is the same (also from one area to another, both "CEA n"),
 *   otherwise the next of the new main author's sequence. A transactional
 *   keeps its "T n".
 * - The main author of an amendment is a party of the transactionals over
 *   it, so it cannot change while one of them is still open (409). That
 *   holds for a transactional too, which others may build on once it
 *   replaced its parents.
 * Optimistic lock on the amendment; the event carries the authors before
 * and after, and the codes when the code changes.
 */
export async function changeAmendmentAuthors(
  ctx: AmendmentContext,
  body: AmendmentAuthorsBody,
): Promise<AmendmentDto> {
  const { actor, amendment, document } = ctx;
  assertReviewer(actor);
  if (amendment.status !== "submitted") {
    fail(
      409,
      "Solo se puede cambiar quién presenta una enmienda presentada y sin decidir",
    );
  }
  assertNotFinal(ctx);

  const currentIds = amendment.authors.map((author) => author.memberId);
  const currentMain = loadedMainAuthor(amendment);
  // The generic "CEA" id is never a member (422 `executive_author`).
  await requireAmendmentBodyMembers(db, actor, {
    listed: body.authorMemberIds,
    named: body.mainAuthorMemberId,
  });
  const nextIds = unique(body.authorMemberIds);
  const nextMain = mainAuthorOrFail(
    pickMainAuthor(nextIds, body.mainAuthorMemberId),
  )!;
  const change = authorsChange({ currentIds, currentMain, nextIds, nextMain });
  if (!change) fail(422, "Quienes la presentan ya son esos");
  await assertMembers(change.added, true);

  const transactional = amendment.kind === "transactional";
  await db.transaction(async (tx) => {
    // Exclusive: a new code takes the next number of a member's sequence.
    await lockDocument(tx, document.id);
    if (change.mainChanged) {
      const [pending] = await tx
        .select({ id: amendments.id })
        .from(amendmentSources)
        .innerJoin(
          amendments,
          eq(amendments.id, amendmentSources.transactionalId),
        )
        .where(
          and(
            eq(amendmentSources.sourceId, amendment.id),
            inArray(amendments.status, ["draft", "submitted"]),
          ),
        )
        .limit(1);
      if (pending) {
        fail(
          409,
          "Hay una transaccional pendiente sobre esta enmienda y su autor principal tiene que aceptarla. Ciérrala antes de cambiar el autor principal",
        );
      }
    }

    // Only a new main author moves the code: with the same one it stays as
    // it was presented, also if the member's acronym changed since. The old
    // code stays taken (its `previousCode` is recorded below).
    let numbering: { memberSeq: number | null; code: string | null } | null =
      null;
    if (!transactional && change.mainChanged) {
      const prefix = (await codePrefixOf(tx, nextMain))!;
      const kept = numberingToKeep(amendment, prefix).memberSeq;
      if (kept !== null) {
        numbering = { memberSeq: kept, code: amendment.code };
      } else {
        // Its row before the numbering lock, the order presenting and
        // publishing take them in (numberAmendments), so they never wait
        // on each other.
        await lockAmendments(tx, document.id, [amendment.id]);
        await lockNumbering(tx, document.id);
        const memberSeq = await nextMemberSeq(tx, document.id, {
          prefix,
          returningAmendmentId: amendment.id,
        });
        numbering = { memberSeq, code: formatAmendmentCode(prefix, memberSeq) };
      }
    }
    const codeChanged = numbering !== null && numbering.code !== amendment.code;

    const updated = await tx
      .update(amendments)
      .set({
        ...(numbering ?? {}),
        meta: {
          ...readMeta(amendment),
          presentingMemberId: nextMain,
        } as StoredAmendmentMeta,
      })
      .where(
        and(
          eq(amendments.id, amendment.id),
          eq(amendments.status, "submitted"),
          buildOptimisticLockCondition(amendments.updatedAt, body.updatedAt),
        ),
      )
      .returning({ id: amendments.id });
    if (updated.length === 0)
      fail(409, "La enmienda ha cambiado. Recarga la página", STALE_WRITE_DATA);

    await tx
      .delete(amendmentAuthors)
      .where(eq(amendmentAuthors.amendmentId, amendment.id));
    await tx
      .insert(amendmentAuthors)
      .values(
        nextIds.map((memberId) => ({ amendmentId: amendment.id, memberId })),
      );

    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: document.id,
      entityType: "amendment",
      entityId: amendment.id,
      type: "amendment_authors_changed",
      // Member ids only: readers mask the executive areas
      // (redactPayloadMembers).
      payload: {
        from: {
          authorMemberIds: [...currentIds].sort(),
          mainAuthorId: currentMain,
        },
        to: { authorMemberIds: [...nextIds].sort(), mainAuthorId: nextMain },
        ...(codeChanged
          ? {
              ...(numbering!.code ? { code: numbering!.code } : {}),
              previousCode: amendment.code,
            }
          : {}),
      },
      actor,
    });
  });

  return amendmentDto(ctx, amendment.id);
}
