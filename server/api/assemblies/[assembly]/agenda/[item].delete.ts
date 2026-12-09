import { fail, readQueryWith } from "../../../../utils/core/http";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { and, eq, inArray } from "drizzle-orm";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import {
  agendaDeleteBlocker,
  carriesGuardedTitle,
} from "~~/shared/utils/agendaSubmissions";
import { agendaItemDeleteQuerySchema } from "~~/shared/utils/schemas/assembly";
import { db } from "../../../../db";
import { agendaItems, liveState, speakingTurns } from "../../../../db/schema";
import { requireCan } from "../../../../utils/domain/actor";
import {
  lockAssembly,
  sheetNotesIn,
  titleDocumentPayload,
} from "../../../../utils/domain/agendaWrites";
import {
  agendaSubtree,
  confirmFinalRootChange,
  loadAgendaItems,
  throwAssemblyMutationError,
} from "../../../../utils/domain/assemblies";
import { agendaSubtreeEntries } from "../../../../utils/domain/changes";
import { removeAllSigningFiles } from "../../../../utils/domain/agreementsSignedFile";
import { removeImageFiles } from "../../../../utils/domain/documentImages";
import {
  lockDocumentsUnder,
  removeDocument,
  removeStoredPdf,
  type DeletedDocumentFiles,
} from "../../../../utils/domain/documents";
import { recordEvent, type Executor } from "../../../../utils/domain/events";
import { resolveAgendaItem } from "../../../../utils/domain/resolvers";
import {
  AGENDA_DELETE_AMENDMENTS_REASON,
  AGENDA_DELETE_LIVE_REASON,
  AGENDA_DELETE_SHEET_REASON,
  AGENDA_DELETE_AGREEMENTS_REASON,
} from "~~/shared/constants/errorReasons";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";

/**
 * Whether the session is on something about to be deleted: the projection
 * shows one of the items or documents, or one of the items has a speaking
 * turn waiting or in progress.
 */
async function sessionIsOn(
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
 * one of them. A root item of a final agenda needs `?confirmFinal=true`
 * (409 `agenda_final` without it) and the event says `afterFinal`.
 *
 * Each document goes as in DELETE .../documents/[document] (removeDocument:
 * its `document_deleted`, votes, projection, then its PDF and images once
 * the delete commits), and each item records its own `agenda_item_deleted`.
 */
export default defineEventHandler(async (event): Promise<{ success: true }> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  const resolved = await resolveAgendaItem(
    assembly.id,
    getRouterParam(event, "item"),
  );
  const { confirmFinal } = readQueryWith(event, agendaItemDeleteQuerySchema);

  let files: DeletedDocumentFiles[] = [];
  try {
    files = await db.transaction(async (tx) => {
      const current = await lockAssembly(tx, assembly.id);
      // Read again under the lock: a concurrent move may have made it a
      // root item (or deleted it) since it was resolved.
      const items = await loadAgendaItems(assembly.id, tx);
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
      const blocker = agendaDeleteBlocker(
        held.map((entry) => entry.amendments),
      );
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
            document.generated === "agreements_record" &&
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
  } catch (error) {
    throwAssemblyMutationError("agenda.delete", error, event);
  }

  // Best effort, once nothing points at them.
  for (const file of files) {
    for (const fileUrl of file.fileUrls) await removeStoredPdf(fileUrl);
    await removeImageFiles(file.images);
    await removeAllSigningFiles([file.signing]);
  }
  return { success: true };
});
