import { createError } from "h3";
import { and, eq, inArray } from "drizzle-orm";
import type { z } from "zod/v4";
import type { AgendaDto, AgendaItemDto } from "~~/shared/types/api";
import { AGREEMENTS_RECORD } from "~~/shared/constants/domain";
import {
  AGENDA_DELETE_AGREEMENTS_REASON,
  AGENDA_DELETE_AMENDMENTS_REASON,
  AGENDA_DELETE_LIVE_REASON,
  AGENDA_DELETE_SHEET_REASON,
} from "~~/shared/constants/errorReasons";
import {
  agendaDeleteBlocker,
  carriesGuardedTitle,
  isAutoItem,
  normalizeItemVoted,
  normalizeSubmissionKinds,
} from "~~/shared/utils/agendaSubmissions";
import type {
  agendaItemBodySchema,
  agendaItemUpdateBodySchema,
  agendaReorderBodySchema,
} from "~~/shared/utils/schemas/assembly";
import { normalizeText } from "~~/shared/utils/schemas/content";
import { db } from "../../db";
import { agendaItems, liveState, speakingTurns } from "../../db/schema";
import { fail } from "../core/http";
import {
  buildOptimisticLockCondition,
  staleWriteError,
} from "../optimisticLock";
import type { Actor } from "./actor";
import {
  lockAssembly,
  nextSiblingOrder,
  sheetNotesIn,
  titleDocumentPayload,
} from "./agendaWrites";
import { removeAllSigningFiles } from "./agreementsSignedFile";
import {
  agendaSubtree,
  confirmFinalRootChange,
  hasAgendaCycle,
  loadAgendaDto,
  loadAgendaItems,
  loadAgendaItemSlug,
  loadPublicItemMarks,
  rootSequence,
  toAgendaItemDto,
  type AgendaItemRow,
  type AssemblyRow,
} from "./assemblies";
import { agendaSubtreeEntries, diffChanges } from "./changes";
import { removeImageFiles } from "./documentImages";
import {
  lockDocumentsUnder,
  removeDocument,
  removeStoredPdf,
  type DeletedDocumentFiles,
} from "./documents";
import { recordEvent, type Executor } from "./events";

/*
 * The writes of the agenda's items written by hand (ARQ-12): create, edit,
 * reorder and delete, each in its own transaction under the assembly lock
 * (lockAssembly), with its event. The routes authorize, read the body and
 * answer; the automatic sub-items of documents are agendaWrites.ts's.
 */

type AgendaItemBody = z.output<typeof agendaItemBodySchema>;
type AgendaItemUpdateBody = z.output<typeof agendaItemUpdateBodySchema>;
type AgendaReorderBody = z.output<typeof agendaReorderBodySchema>;

/**
 * Adds an item at the end of its parent (or of the root items). A root item
 * on a final agenda needs `confirmFinal` (409 `agenda_final` without it) and
 * its event says `afterFinal`. With `acceptsSubmissions` members present
 * documents under it, of the kinds in `submissionKinds` (none means every
 * kind). `voted` («Se vota el punto») defaults to false.
 */
export async function createAgendaItem(
  actor: Actor,
  assembly: AssemblyRow,
  body: AgendaItemBody,
): Promise<AgendaItemDto> {
  const parentId = body.parentId ?? null;
  const acceptsSubmissions = body.acceptsSubmissions ?? false;
  const submissionKinds = normalizeSubmissionKinds(
    acceptsSubmissions,
    body.submissionKinds,
  );
  const voted = normalizeItemVoted(acceptsSubmissions, body.voted ?? false);

  const item = await db.transaction(async (tx) => {
    const current = await lockAssembly(tx, assembly.id);
    let afterFinal = false;
    if (parentId === null) {
      afterFinal = await confirmFinalRootChange(
        tx,
        current.id,
        body.confirmFinal,
      );
    } else {
      const [parent] = await tx
        .select({ id: agendaItems.id })
        .from(agendaItems)
        .where(
          and(
            eq(agendaItems.id, parentId),
            eq(agendaItems.assemblyId, assembly.id),
          ),
        );
      if (!parent) {
        throw createError({
          statusCode: 422,
          message: "El punto superior no existe",
        });
      }
    }

    const [created] = await tx
      .insert(agendaItems)
      .values({
        assemblyId: assembly.id,
        parentId,
        title: body.title,
        description: body.description ?? null,
        acceptsSubmissions,
        submissionKinds,
        voted,
        order: await nextSiblingOrder(tx, assembly.id, parentId),
      })
      .returning();
    if (!created) {
      throw createError({
        statusCode: 500,
        message: "No se pudo crear el punto",
      });
    }

    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "agenda_item",
      entityId: created.id,
      type: "agenda_item_created",
      payload: {
        parentId,
        title: created.title,
        ...(acceptsSubmissions ? { acceptsSubmissions, submissionKinds } : {}),
        ...(voted ? { voted } : {}),
        ...(afterFinal ? { afterFinal: true } : {}),
      },
      actor,
    });
    return created;
  });

  // An item written by hand carries no document's title nor a withheld
  // one: everyone gets it, with its title.
  return toAgendaItemDto(item, {
    titleHidden: false,
    unlisted: false,
    publicTitleHidden: false,
    slug: await loadAgendaItemSlug(db, assembly.id, item.id),
  });
}

/**
 * Edits an item. Changing `parentId` moves it to the end of its new parent.
 * Once the agenda is final, renaming a root item, moving one under another
 * item or making a sub-item a root item needs `confirmFinal` (409
 * `agenda_final` without it) and the event says `afterFinal`.
 * `submissionKinds` left out keeps the stored kinds; they are emptied when
 * the item stops accepting submissions. `voted` («Se vota el punto») left
 * out keeps the stored value, and never needs `confirmFinal`. A new title
 * given to an automatic sub-item makes it its own (`titleCustom`): it no
 * longer follows the title of its document. A new title given to an item
 * that stayed after its document moved away or was deleted makes it an
 * ordinary one (`hiddenWithDocumentId` and `titleWithheld` cleared).
 *
 * `readsTitle` is canReadItemTitle's answer, which the route asks first: an
 * account that may not read the item's title (`assembly:manage` without
 * `document:manage`, on an item that carries the title of a draft) gets it
 * without title or description, so what it sends for both is ignored and
 * the answer hides them again.
 */
export async function updateAgendaItem(
  actor: Actor,
  assembly: AssemblyRow,
  item: AgendaItemRow,
  parsed: AgendaItemUpdateBody,
  readsTitle: boolean,
): Promise<AgendaItemDto> {
  const body = readsTitle
    ? parsed
    : { ...parsed, title: item.title, description: undefined };

  const newParentId =
    body.parentId === undefined ? item.parentId : body.parentId;
  const moved = newParentId !== item.parentId;
  const acceptsSubmissions = body.acceptsSubmissions ?? item.acceptsSubmissions;
  const submissionKinds = normalizeSubmissionKinds(
    acceptsSubmissions,
    body.submissionKinds ?? item.submissionKinds,
  );
  // Left out (a partial body such as the submissions switch's), it keeps
  // what is stored; never on an item where members present.
  const voted = normalizeItemVoted(
    acceptsSubmissions,
    body.voted ?? item.voted,
  );
  // The body's title is normalized (agendaItemBodySchema); the stored one
  // of an automatic sub-item is its document's, as written.
  const renamed =
    readsTitle &&
    body.title !== normalizeText(item.title).replace(/\s+/g, " ").trim();
  const titleCustom = item.titleCustom || (isAutoItem(item) && renamed);
  // With a title of its own, an item kept after its document moved away or
  // was deleted no longer carries that document's title.
  const releases =
    renamed &&
    (item.hiddenWithDocumentId !== null || item.titleWithheld) &&
    !isAutoItem(item);

  const updated = await db.transaction(async (tx) => {
    const current = await lockAssembly(tx, assembly.id);
    let order: number | undefined;
    // What changes the root items: a move from or to the root level, and
    // a new title of a root item. Description, submissions and «Se vota
    // el punto» do not.
    const changesRoots =
      (moved && (item.parentId === null || newParentId === null)) ||
      (item.parentId === null && body.title !== item.title);
    const afterFinal =
      changesRoots &&
      (await confirmFinalRootChange(tx, current.id, body.confirmFinal));

    if (moved) {
      if (newParentId !== null) {
        const items = await loadAgendaItems(tx, assembly.id);
        if (!items.some((candidate) => candidate.id === newParentId)) {
          throw createError({
            statusCode: 422,
            message: "El punto superior no existe",
          });
        }
        if (agendaSubtree(items, item.id).has(newParentId)) {
          throw createError({
            statusCode: 422,
            message: "Un punto no puede colgar de sí mismo ni de sus subpuntos",
          });
        }
      }
      order = await nextSiblingOrder(tx, assembly.id, newParentId);
    }

    const [row] = await tx
      .update(agendaItems)
      .set({
        title: body.title,
        ...(body.description !== undefined
          ? { description: body.description }
          : {}),
        acceptsSubmissions,
        submissionKinds,
        voted,
        titleCustom,
        ...(releases
          ? { hiddenWithDocumentId: null, titleWithheld: false }
          : {}),
        ...(moved ? { parentId: newParentId, order } : {}),
      })
      .where(
        and(
          eq(agendaItems.id, item.id),
          eq(agendaItems.assemblyId, assembly.id),
          buildOptimisticLockCondition(agendaItems.updatedAt, body.updatedAt),
        ),
      )
      .returning();
    if (!row) {
      throw staleWriteError(
        "El punto ha cambiado mientras lo editabas. Recarga e inténtalo de nuevo",
      );
    }

    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "agenda_item",
      entityId: item.id,
      type: "agenda_item_updated",
      payload: {
        ...(moved ? { from: item.parentId, to: newParentId } : {}),
        // The optimistic lock guarantees `item` is the row just replaced.
        changes: diffChanges(item, row, {
          keys: [
            "title",
            "description",
            "acceptsSubmissions",
            "submissionKinds",
            "voted",
            "parentId",
          ],
        }),
        ...(afterFinal ? { afterFinal: true } : {}),
        // An item that carries a document's title (an automatic sub-item,
        // or one that stayed after its document moved away): the history
        // shows its events only to those who see that document.
        ...titleDocumentPayload(item),
      },
      actor,
    });
    return row;
  });

  const [publicMarks, slug] = await Promise.all([
    loadPublicItemMarks(db, assembly.id),
    loadAgendaItemSlug(db, assembly.id, updated.id),
  ]);
  return toAgendaItemDto(updated, {
    titleHidden: !readsTitle,
    unlisted: publicMarks.unlisted.has(updated.id),
    publicTitleHidden: publicMarks.titleHidden.has(updated.id),
    withdrawn: publicMarks.withdrawn.has(updated.id),
    slug,
  });
}

/**
 * Sets parent and order of the listed items; the rest keep theirs. Every id
 * and parent must belong to the assembly and the result must be a tree. Once
 * the agenda is final, changing the sequence of root items needs
 * `confirmFinal` (409 `agenda_final` without it) and the event says
 * `afterFinal`. Returns the whole agenda, as GET does.
 */
export async function reorderAgenda(
  actor: Actor,
  assembly: AssemblyRow,
  body: AgendaReorderBody,
): Promise<AgendaDto> {
  await db.transaction(async (tx) => {
    const current = await lockAssembly(tx, assembly.id);
    const items = await loadAgendaItems(tx, assembly.id);
    const byId = new Map(items.map((item) => [item.id, item]));

    for (const entry of body.items) {
      if (
        !byId.has(entry.id) ||
        (entry.parentId !== null && !byId.has(entry.parentId))
      ) {
        throw createError({
          statusCode: 422,
          message: "Algún punto no pertenece a esta asamblea",
        });
      }
    }

    const changes = body.items.filter((entry) => {
      const item = byId.get(entry.id)!;
      return item.parentId !== entry.parentId || item.order !== entry.order;
    });
    if (changes.length === 0) return;

    const next = items.map((item) => {
      const change = changes.find((entry) => entry.id === item.id);
      return change
        ? { ...item, parentId: change.parentId, order: change.order }
        : item;
    });
    if (hasAgendaCycle(new Map(next.map((item) => [item.id, item.parentId])))) {
      throw createError({
        statusCode: 422,
        message: "Un punto no puede colgar de sí mismo ni de sus subpuntos",
      });
    }
    const afterFinal =
      rootSequence(items).join(",") !== rootSequence(next).join(",") &&
      (await confirmFinalRootChange(tx, current.id, body.confirmFinal));

    for (const change of changes) {
      await tx
        .update(agendaItems)
        .set({ parentId: change.parentId, order: change.order })
        .where(eq(agendaItems.id, change.id));
    }
    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "assembly",
      entityId: assembly.id,
      type: "agenda_reordered",
      payload: {
        itemIds: changes.map((change) => change.id),
        // Where each listed item was and where it went.
        moves: changes.map((change) => {
          const item = byId.get(change.id)!;
          return {
            id: change.id,
            from: { parentId: item.parentId, order: item.order },
            to: { parentId: change.parentId, order: change.order },
          };
        }),
        ...(afterFinal ? { afterFinal: true } : {}),
      },
      actor,
    });
  });

  return await loadAgendaDto(actor, assembly);
}

/**
 * Whether the session is on something about to be deleted: the projection
 * shows one of the items or documents, or one of the items has a speaking
 * turn waiting or in progress.
 */
export async function sessionIsOn(
  tx: Executor,
  assemblyId: string,
  itemIds: string[],
  documentIds: string[],
): Promise<boolean> {
  const [live] = await tx
    .select({
      agendaItemId: liveState.agendaItemId,
      documentId: liveState.documentId,
    })
    .from(liveState)
    .where(eq(liveState.assemblyId, assemblyId));
  if (live?.agendaItemId && itemIds.includes(live.agendaItemId)) return true;
  if (live?.documentId && documentIds.includes(live.documentId)) return true;
  const [turn] = await tx
    .select({ id: speakingTurns.id })
    .from(speakingTurns)
    .where(
      and(
        eq(speakingTurns.assemblyId, assemblyId),
        inArray(speakingTurns.agendaItemId, itemIds),
        inArray(speakingTurns.status, ["waiting", "speaking"]),
      ),
    )
    .limit(1);
  return turn !== undefined;
}

/**
 * Deletes an item with its sub-items and every document under them
 * (assembly:manage). Only amendments keep it: while any of those documents
 * has an amendment of any status (drafts and withdrawn ones included) the
 * answer is 409 `agenda_item_amendments` with how many. What the session
 * recorded about the items keeps it too (sheetNotesIn: the control sheet's
 * result by hand, treated mark or observations, never the old `listed`
 * mark, and votes on the items themselves, voided ones included): 409
 * `agenda_item_sheet`. During the session it is also refused (409
 * `agenda_item_live`) while the projection or an open speaking turn is on
 * one of them. A root item of a final agenda needs `confirmFinal` (409
 * `agenda_final` without it) and the event says `afterFinal`.
 *
 * Each document goes as in DELETE .../documents/[document] (removeDocument:
 * its `document_deleted`, votes, projection), and each item records its own
 * `agenda_item_deleted`. Returns the documents' files, which the caller
 * removes once the delete commits (removeDeletedAgendaFiles).
 */
export async function deleteAgendaItem(
  actor: Actor,
  assembly: AssemblyRow,
  resolved: AgendaItemRow,
  confirmFinal: boolean | undefined,
): Promise<DeletedDocumentFiles[]> {
  return db.transaction(async (tx) => {
    const current = await lockAssembly(tx, assembly.id);
    // Read again under the lock: a concurrent move may have made it a
    // root item (or deleted it) since it was resolved.
    const items = await loadAgendaItems(tx, assembly.id);
    const item = items.find((candidate) => candidate.id === resolved.id);
    if (!item) {
      throw createError({
        statusCode: 404,
        message: "Punto no encontrado",
      });
    }
    const afterFinal =
      item.parentId === null &&
      (await confirmFinalRootChange(tx, current.id, confirmFinal));

    const itemIds = [...agendaSubtree(items, item.id)];
    // Locked FOR UPDATE after the assembly: an amendment being inserted
    // finishes first and is counted, and no document moves in or out
    // meanwhile (creating, moving and deleting one take the assembly lock).
    const held = await lockDocumentsUnder(tx, itemIds);
    const blocker = agendaDeleteBlocker(held.map((entry) => entry.amendments));
    if (blocker) {
      fail(
        409,
        "No se puede eliminar: hay documentos con enmiendas en este punto o en sus subpuntos",
        {
          reason: AGENDA_DELETE_AMENDMENTS_REASON,
          ...blocker,
        },
      );
    }
    // The acta de acuerdos once voted is the session's ratified record
    // (art. 29.2 RFAG): it never goes with the agenda, so a closed
    // assembly always keeps it (user's decision of 2026-12-09).
    if (
      held.some(
        ({ document }) =>
          document.generated === AGREEMENTS_RECORD &&
          document.finalVoteId !== null,
      )
    ) {
      fail(
        409,
        "No se puede eliminar: este punto contiene el acta de acuerdos ya votada",
        { reason: AGENDA_DELETE_AGREEMENTS_REASON },
      );
    }
    if (await sheetNotesIn(tx, itemIds)) {
      fail(
        409,
        "No se puede eliminar: hay votaciones o anotaciones de la hoja de control de este punto o de sus subpuntos",
        { reason: AGENDA_DELETE_SHEET_REASON },
      );
    }
    if (
      current.status === "in_session" &&
      (await sessionIsOn(
        tx,
        assembly.id,
        itemIds,
        held.map((entry) => entry.document.id),
      ))
    ) {
      fail(
        409,
        "No se puede eliminar durante la sesión: se está tratando este punto, un subpunto o uno de sus documentos",
        { reason: AGENDA_DELETE_LIVE_REASON },
      );
    }

    const removed: DeletedDocumentFiles[] = [];
    for (const { document } of held) {
      removed.push(
        await removeDocument(tx, {
          assemblyId: assembly.id,
          document,
          actor,
          // The items go below, each with its own event.
          keepAgendaItem: true,
        }),
      );
    }

    // The item itself first, then what hung from it. Its event lists the
    // sub-items written by hand; one that carries the title of a document
    // (titleDocumentId) says it only in its own event, which the history
    // shows to those who could see that document.
    const entries = agendaSubtreeEntries(items, item.id);
    const byId = new Map(items.map((candidate) => [candidate.id, candidate]));
    for (const entry of entries) {
      const row = byId.get(entry.id)!;
      const isRoot = row.id === item.id;
      await recordEvent(tx, {
        assemblyId: assembly.id,
        entityType: "agenda_item",
        entityId: row.id,
        type: "agenda_item_deleted",
        // An explicit allowlist: what was deleted, never the whole row.
        payload: {
          parentId: row.parentId,
          title: row.title,
          deletedIds: isRoot ? itemIds : [row.id],
          deletedItems: isRoot
            ? entries.filter(
                (candidate) =>
                  candidate.id === item.id ||
                  !carriesGuardedTitle(byId.get(candidate.id)!),
              )
            : [entry],
          ...(isRoot ? { deletedDocuments: held.length } : { cascade: true }),
          ...titleDocumentPayload(row),
          ...(isRoot && afterFinal ? { afterFinal: true } : {}),
        },
        actor,
      });
    }
    await tx
      .delete(agendaItems)
      .where(
        and(
          eq(agendaItems.id, item.id),
          eq(agendaItems.assemblyId, assembly.id),
        ),
      );
    return removed;
  });
}

/**
 * The PDFs, images and signing PDFs of the documents deleteAgendaItem took
 * away: best effort, once nothing points at them (after the commit).
 */
export async function removeDeletedAgendaFiles(
  files: DeletedDocumentFiles[],
): Promise<void> {
  for (const file of files) {
    for (const fileUrl of file.fileUrls) await removeStoredPdf(fileUrl);
    await removeImageFiles(file.images);
    await removeAllSigningFiles([file.signing]);
  }
}
