import { fail } from "../core/http";
import { and, eq, ne } from "drizzle-orm";
import { db } from "../../db";
import {
  amendmentAcceptances,
  amendmentAuthors,
  amendments,
} from "../../db/schema";
import { cuid } from "../../db/schema/common";
import type {
  AmendmentKind,
  AmendmentStatus,
} from "../../../shared/constants/domain";
import { PERMISSION_KEYS } from "../../../shared/constants/permissions";
import type {
  AmendmentComposerAuthorsDto,
  AmendmentDraftBody,
  AmendmentDto,
  AmendmentUpdateBody,
} from "../../../shared/types/api";
import {
  buildOptimisticLockCondition,
  STALE_WRITE_DATA,
} from "../optimisticLock";
import { canModerate } from "./actor";
import { recordEvent } from "./events";
import {
  loadExecutiveMemberIds,
  requireAmendmentBodyMembers,
} from "./executiveMembers";
import { toMemberRef } from "../members/dto";
import { assertOpImagesBelong } from "./documentImages";
import { MAIN_AUTHOR_MESSAGES, pickMainAuthor } from "./reviewState";
import {
  amendmentSortKey,
  prepareAmendmentOps,
  readMeta,
  requestedDraftAuthorIds,
  type StoredAmendmentMeta,
  unauthorizedTransactionalAuthors,
} from "./amendmentRules";
import {
  type AmendmentContext,
  assertAmendable,
  assertValidOps,
  type DocumentAmendmentContext,
  involvedMemberIds,
  loadBaseBlocks,
  loadedMainAuthor,
  orderAuthors,
  otherInsertedIds,
  resolveDraftAuthors,
  mainAuthorOrFail,
} from "./amendmentContext";
import { lockDocument } from "./amendmentLocks";
import { amendmentDto } from "./amendmentDtos";

/**
 * Amendment drafts (part of amendments.ts, MAN-11): create, edit, delete,
 * and the composer's authors.
 */

// Drafts -------------------------------------------------------------------

export async function createAmendmentDraft(
  ctx: DocumentAmendmentContext,
  body: AmendmentDraftBody,
): Promise<AmendmentDto> {
  const { actor, document } = ctx;
  const onBehalf = Boolean(body.onBehalfOfMemberId) && canModerate(actor);
  if (!actor.can(PERMISSION_KEYS.AMENDMENT_CREATE) && !onBehalf) {
    fail(403, "No tienes permiso para presentar enmiendas");
  }
  assertAmendable(ctx);
  // Every executive office is named by its real id (an account that does
  // not see them reads their list to compose this); the generic "CEA" id
  // is never a member (422 `executive_author`).
  await requireAmendmentBodyMembers(db, actor, {
    listed: body.authorMemberIds,
    named: body.mainAuthorMemberId,
  });
  const authors = await resolveDraftAuthors(actor, body);
  // With co-authors, the main author has to be named (pickMainAuthor).
  const mainAuthorId = mainAuthorOrFail(
    pickMainAuthor(authors.memberIds, body.mainAuthorMemberId),
  )!;
  const base = await loadBaseBlocks(document);

  const id = await db.transaction(async (tx) => {
    await lockDocument(tx, document.id);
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
      presentingMemberId: mainAuthorId,
      ...(body.globalReplace ? { globalReplace: body.globalReplace } : {}),
    };
    const [row] = await tx
      .insert(amendments)
      .values({
        documentId: document.id,
        baseVersionId: document.baseVersionId!,
        kind: body.kind,
        status: "draft",
        admission: "pending",
        ops,
        meta,
        justification: body.justification,
        positionKey: amendmentSortKey(ops, base),
        createdByUserId: actor.user.id,
      })
      .returning({ id: amendments.id });
    await tx.insert(amendmentAuthors).values(
      authors.memberIds.map((memberId) => ({
        amendmentId: row!.id,
        memberId,
      })),
    );

    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: document.id,
      entityType: "amendment",
      entityId: row!.id,
      type: "amendment_created",
      payload: {
        kind: body.kind,
        authorMemberIds: authors.memberIds,
        mainAuthorId,
        ...(body.onBehalfOfMemberId
          ? { onBehalfOfMemberId: body.onBehalfOfMemberId }
          : {}),
      },
      actor,
    });
    return row!.id;
  });

  return amendmentDto(ctx, id);
}

/**
 * Whether the composer may read the real authors of an amendment
 * (amendmentComposerAuthors): exactly whoever may edit it, so the same
 * checks as updateAmendmentDraft, in the same order. An author of a draft
 * ("ok") still needs the document and the assembly to take edits
 * (assertAmendable), which the caller checks.
 */
export function composerAuthorsAccess(input: {
  isAuthor: boolean;
  status: AmendmentStatus;
}): "ok" | "not_author" | "not_draft" {
  if (!input.isAuthor) return "not_author";
  return input.status === "draft" ? "ok" : "not_draft";
}

/**
 * The real authors of a draft, for its composer and nothing else: the one
 * read where an account that does not see the executive offices gets the
 * ones among the authors of an amendment, so it sees which it named and
 * takes them out one by one. Only while the draft can be edited: once the
 * document is voted or the assembly closed it answers 409, as the PUT does.
 * Members only, never who acted for them. Every other answer about the
 * same draft keeps the generic "CEA" (redactAuthors).
 */
export function amendmentComposerAuthors(
  ctx: AmendmentContext,
): AmendmentComposerAuthorsDto {
  const { amendment } = ctx;
  const access = composerAuthorsAccess({
    isAuthor: ctx.isAuthor,
    status: amendment.status,
  });
  if (access === "not_author") {
    fail(403, "Solo los autores pueden editar la enmienda");
  }
  if (access === "not_draft") fail(409, "Solo se pueden editar borradores");
  assertAmendable(ctx);
  const mainAuthorId = loadedMainAuthor(amendment);
  return {
    authors: orderAuthors(
      amendment.authors.map((author) => toMemberRef(author.member)),
      mainAuthorId ?? undefined,
    ),
    mainAuthorId,
  };
}

export async function updateAmendmentDraft(
  ctx: AmendmentContext,
  body: AmendmentUpdateBody,
): Promise<AmendmentDto> {
  const { actor, amendment, document } = ctx;
  if (!ctx.isAuthor) fail(403, "Solo los autores pueden editar la enmienda");
  if (amendment.status !== "draft")
    fail(409, "Solo se pueden editar borradores");
  assertAmendable(ctx);

  const currentAuthorIds = amendment.authors.map((author) => author.memberId);
  // The executive offices among the authors are named by their real ids,
  // which whoever edits the draft reads in the composer
  // (amendmentComposerAuthors); the generic "CEA" id is never one (422
  // `executive_author`). The actor passed the checks of that read just
  // above, so the offices already among the authors (`known`) are ones it
  // reads there and may keep even when it may not name any other.
  await requireAmendmentBodyMembers(db, actor, {
    listed: body.authorMemberIds,
    named: body.mainAuthorMemberId,
    known: currentAuthorIds,
  });

  const transactional = amendment.kind === "transactional";
  if (transactional && body.kind) {
    fail(422, "No se puede cambiar el tipo de una transaccional");
  }
  const kind: AmendmentKind = transactional
    ? "transactional"
    : (body.kind ?? amendment.kind);
  const meta = readMeta(amendment);

  // A new main author must already be an author or be added now; it then
  // anchors the authors, as the stored one does: `authorMemberIds` lists
  // the others.
  const requestedMain = body.mainAuthorMemberId || undefined;
  if (
    requestedMain &&
    ![
      ...currentAuthorIds,
      ...(body.authorMemberIds ?? []),
      body.onBehalfOfMemberId,
    ].includes(requestedMain)
  ) {
    fail(422, MAIN_AUTHOR_MESSAGES.not_author);
  }
  const anchor = requestedMain ?? meta.presentingMemberId;
  const requestedAuthorIds = requestedDraftAuthorIds({
    authorMemberIds: body.authorMemberIds,
    onBehalfOfMemberId: body.onBehalfOfMemberId,
    actorMemberId: actor.memberId,
    presentingMemberId: anchor,
    currentAuthorIds,
  });
  const authorsChanged =
    requestedAuthorIds !== undefined ||
    Boolean(body.onBehalfOfMemberId) ||
    (requestedMain !== undefined && requestedMain !== meta.presentingMemberId);
  const authors = authorsChanged
    ? await resolveDraftAuthors(actor, {
        onBehalfOfMemberId: body.onBehalfOfMemberId,
        authorMemberIds:
          requestedAuthorIds ?? currentAuthorIds.filter((id) => id !== anchor),
        currentPresentingId: anchor,
      })
    : null;
  // Joint ordinary amendments may name any active member, but only the
  // parties may sign a transactional (as in createTransactionalAmendment).
  if (
    authors &&
    transactional &&
    !canModerate(actor) &&
    unauthorizedTransactionalAuthors(authors.memberIds, {
      actorMemberId: actor.memberId,
      currentAuthorIds,
      partyMemberIds: [
        ...involvedMemberIds(amendment),
        document.proponentMemberId,
        ...document.coProponentMemberIds,
      ],
      executiveIds: await loadExecutiveMemberIds(db),
    }).length > 0
  ) {
    fail(
      403,
      "Solo las partes de la transaccional pueden figurar como autoras",
    );
  }

  // The main author: the one named, or the stored one while it is still an
  // author (a draft the Mesa presents on behalf of a member takes it).
  const nextAuthorIds = authors ? authors.memberIds : currentAuthorIds;
  const mainAuthorId =
    authors || body.mainAuthorMemberId !== undefined
      ? mainAuthorOrFail(
          pickMainAuthor(
            nextAuthorIds,
            body.mainAuthorMemberId,
            authors?.presentingMemberId ?? meta.presentingMemberId,
          ),
        )
      : null;

  const nextMeta: StoredAmendmentMeta = { ...meta };
  if (mainAuthorId) nextMeta.presentingMemberId = mainAuthorId;
  if (body.globalReplace === null) delete nextMeta.globalReplace;
  else if (body.globalReplace) nextMeta.globalReplace = body.globalReplace;

  const base = await loadBaseBlocks(document);

  await db.transaction(async (tx) => {
    await lockDocument(tx, document.id);
    const { ops, errors } = prepareAmendmentOps({
      ops: body.ops ?? amendment.ops,
      base,
      takenIds: await otherInsertedIds(tx, document.id, amendment.id),
      newId: cuid,
    });
    assertValidOps(errors);
    // Images it inserts are this document's own.
    await assertOpImagesBelong(document.id, ops);

    const updated = await tx
      .update(amendments)
      .set({
        kind,
        ops,
        meta: nextMeta,
        justification: body.justification ?? amendment.justification,
        positionKey: amendmentSortKey(ops, base),
      })
      .where(
        and(
          eq(amendments.id, amendment.id),
          eq(amendments.status, "draft"),
          buildOptimisticLockCondition(amendments.updatedAt, body.updatedAt),
        ),
      )
      .returning({ id: amendments.id });
    if (updated.length === 0)
      fail(409, "La enmienda ha cambiado. Recarga la página", STALE_WRITE_DATA);

    if (authors) {
      await tx
        .delete(amendmentAuthors)
        .where(eq(amendmentAuthors.amendmentId, amendment.id));
      await tx.insert(amendmentAuthors).values(
        authors.memberIds.map((memberId) => ({
          amendmentId: amendment.id,
          memberId,
        })),
      );
    }

    // The parties accepted a text: a new one needs their answer again.
    if (transactional && body.ops !== undefined) {
      await tx
        .update(amendmentAcceptances)
        .set({ decision: "pending", decidedAt: null, recordedByUserId: null })
        .where(
          and(
            eq(amendmentAcceptances.amendmentId, amendment.id),
            actor.memberId
              ? ne(amendmentAcceptances.memberId, actor.memberId)
              : undefined,
          ),
        );
    }

    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: document.id,
      entityType: "amendment",
      entityId: amendment.id,
      type: "amendment_updated",
      payload: {
        kind,
        ...(authors ? { authorMemberIds: authors.memberIds } : {}),
        ...(mainAuthorId ? { mainAuthorId } : {}),
        ...(body.onBehalfOfMemberId
          ? { onBehalfOfMemberId: body.onBehalfOfMemberId }
          : {}),
      },
      actor,
    });
  });

  return amendmentDto(ctx, amendment.id);
}

export async function deleteAmendmentDraft(
  ctx: AmendmentContext,
): Promise<{ success: true }> {
  const { amendment } = ctx;
  if (!ctx.isAuthor) fail(403, "Solo los autores pueden eliminar la enmienda");
  if (amendment.status !== "draft")
    fail(409, "Solo se pueden eliminar borradores");

  await db.transaction(async (tx) => {
    const deleted = await tx
      .delete(amendments)
      .where(
        and(eq(amendments.id, amendment.id), eq(amendments.status, "draft")),
      )
      .returning({ id: amendments.id });
    if (deleted.length === 0) fail(409, "La enmienda ya no es un borrador");
    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: ctx.document.id,
      entityType: "amendment",
      entityId: amendment.id,
      type: "amendment_deleted",
      // An explicit allowlist (never the correction note): enough to say
      // what was deleted and who still sees it once the row is gone
      // (insidersOfPayload). Only kind and code reach non-Admins.
      payload: {
        kind: amendment.kind,
        code: amendment.code,
        documentId: ctx.document.id,
        createdByUserId: amendment.createdByUserId,
        submittedByUserId: amendment.submittedByUserId,
        authorMemberIds: amendment.authors.map((author) => author.memberId),
        mainAuthorId: loadedMainAuthor(amendment),
        ...(amendment.kind === "transactional"
          ? { sourceIds: amendment.sources.map((source) => source.sourceId) }
          : {}),
      },
      actor: ctx.actor,
    });
  });
  return { success: true };
}
