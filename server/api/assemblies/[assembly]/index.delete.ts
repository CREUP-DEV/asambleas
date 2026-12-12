import { createError, defineEventHandler } from "h3";
import { and, asc, count, eq } from "drizzle-orm";
import { AUDIT_ACTIONS } from "~~/shared/constants/activity";
import { DRIVE_COPY_PENDING_REASON } from "~~/shared/constants/errorReasons";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { buildAssemblySlug } from "~~/shared/utils/slug";
import { db } from "../../../db";
import {
  agendaItems,
  assemblies,
  documents,
  events,
  seatingPlans,
} from "../../../db/schema";
import { requireCan } from "../../../utils/domain/actor";
import { removeAllSigningFiles } from "../../../utils/domain/agreementsSignedFile";
import { throwAssemblyMutationError } from "../../../utils/domain/assemblies";
import { recordAudit } from "../../../utils/domain/audit";
import {
  previousConvocationFiles,
  removeConvocationPdf,
} from "../../../utils/domain/convocation";
import { removeImageFiles } from "../../../utils/domain/documentImages";
import {
  assemblyDocumentFiles,
  removeStoredPdf,
} from "../../../utils/domain/documents";
import { recordEvent, type Executor } from "../../../utils/domain/events";
import { removeSeatingPlanImages } from "../../../utils/seating/images";
import { removeAssemblyPackages } from "../../../utils/export/package/storage";
import { resolveAssemblyRoute } from "../../../utils/domain/assemblyRoute";
import { fail } from "../../../utils/core/http";
import { requestDriveSyncNow } from "../../../utils/drive/queue";
import { driveRetractionPending } from "../../../utils/drive/service";

/** Most events copied into the deletion's audit row (drafts hold few). */
const DELETED_EVENTS_LIMIT = 1_000;

/**
 * What survives a draft assembly in its `assembly.delete` row: the events
 * cascade away with it, so a compact copy of them (no payloads) and the
 * counts of what it held go into `before`.
 */
async function deletedAssemblyTrace(tx: Executor, assemblyId: string) {
  const history = await tx
    .select({
      type: events.type,
      entityType: events.entityType,
      entityId: events.entityId,
      actorUserId: events.actorUserId,
      actorMemberId: events.actorMemberId,
      impersonationId: events.impersonationId,
      createdAt: events.createdAt,
    })
    .from(events)
    .where(eq(events.assemblyId, assemblyId))
    .orderBy(asc(events.createdAt), asc(events.id))
    .limit(DELETED_EVENTS_LIMIT + 1);
  const [agenda] = await tx
    .select({ value: count() })
    .from(agendaItems)
    .where(eq(agendaItems.assemblyId, assemblyId));
  const [docs] = await tx
    .select({ value: count() })
    .from(documents)
    .where(eq(documents.assemblyId, assemblyId));
  return {
    agendaItemCount: agenda?.value ?? 0,
    documentCount: docs?.value ?? 0,
    events: history.slice(0, DELETED_EVENTS_LIMIT).map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
    })),
    eventsTruncated: history.length > DELETED_EVENTS_LIMIT,
  };
}

/**
 * Leaves the deletion's transaction, rolled back, when its copy in Drive
 * still has to retire the assembly's documents.
 */
class DriveCopyPending extends Error {}

/**
 * Deletes a draft assembly with everything it holds. The audit row
 * `assembly.delete` keeps a summary, the counts and a compact copy of its
 * history (deletedAssemblyTrace). 409 `drive_copy_pending` while its copy
 * in Drive has not retired its documents (driveRetractionPending, read in
 * the transaction with the assembly's row locked: a sync that starts
 * writing to its folder takes that row too, before its first write, so it
 * is either seen there or finds the assembly gone); after the rollback the
 * request asks for that sync now, never calls Google itself (503 when it
 * could not be queued). Once it ran, or the copy is stopped («Dejar de
 * copiar»), the deletion goes ahead. Once committed, its convocatoria, its
 * room's images, its packages and its documents' PDFs, images and signing
 * PDFs leave the disk (assemblyDocumentFiles, read in the transaction
 * before the rows cascade).
 */
export default defineEventHandler(async (event): Promise<{ success: true }> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  if (assembly.status !== "draft") {
    throw createError({
      statusCode: 409,
      message: "Solo se pueden eliminar asambleas en borrador",
    });
  }
  // Its room's cached images go with it (the rows cascade).
  const [seating] = await db
    .select({ id: seatingPlans.id })
    .from(seatingPlans)
    .where(eq(seatingPlans.assemblyId, assembly.id));

  try {
    const { files, convocations } = await db.transaction(async (tx) => {
      // The row first (FOR UPDATE, which a sync's KEY SHARE waits for), then
      // the copy's state as committed by then.
      await tx
        .select({ id: assemblies.id })
        .from(assemblies)
        .where(eq(assemblies.id, assembly.id))
        .for("update");
      if (await driveRetractionPending(assembly.id, tx)) {
        throw new DriveCopyPending();
      }
      // Notify first: the event row needs the assembly and goes away with it,
      // but the notification still reaches open streams on commit.
      await recordEvent(tx, {
        assemblyId: assembly.id,
        entityType: "assembly",
        entityId: assembly.id,
        type: "assembly_deleted",
        actor,
      });
      // Read before the delete: the events cascade with the assembly.
      const trace = await deletedAssemblyTrace(tx, assembly.id);
      // Read before the rows cascade: their files stay on disk otherwise
      // (DAT-3).
      const files = await assemblyDocumentFiles(tx, assembly.id);
      // The convocatorias it replaced, kept on disk (UXS-15): only its
      // events say where, and they cascade too.
      const convocations = await previousConvocationFiles(tx, assembly.id);
      const deleted = await tx
        .delete(assemblies)
        .where(
          and(eq(assemblies.id, assembly.id), eq(assemblies.status, "draft")),
        )
        .returning({ id: assemblies.id });
      if (deleted.length === 0) {
        throw createError({
          statusCode: 409,
          message: "Solo se pueden eliminar asambleas en borrador",
        });
      }
      // The audit log has no foreign key, so it keeps the trace of the deletion.
      await recordAudit(tx, {
        event,
        actor,
        action: AUDIT_ACTIONS.ASSEMBLY_DELETE,
        targetType: "assembly",
        targetId: assembly.id,
        assemblyId: assembly.id,
        before: {
          slug: buildAssemblySlug(assembly),
          number: assembly.number,
          type: assembly.type,
          startDate: assembly.startDate.toISOString(),
          location: assembly.location,
          ...trace,
        },
      });
      return { files, convocations };
    });
    // Its signed convocatoria, if any, and the ones it replaced have nobody
    // pointing to them any more.
    await removeConvocationPdf(assembly.convocationFileUrl);
    for (const fileUrl of convocations) await removeConvocationPdf(fileUrl);
    if (seating) await removeSeatingPlanImages(seating.id);
    await removeAssemblyPackages(assembly.id);
    // Its documents' PDFs, images and signing PDFs, best effort, once
    // nothing points at them.
    for (const file of files) {
      for (const fileUrl of file.fileUrls) await removeStoredPdf(fileUrl);
      await removeImageFiles(file.images);
    }
    await removeAllSigningFiles(files.map((file) => file.signing));
    return { success: true };
  } catch (error) {
    if (error instanceof DriveCopyPending) {
      // The 409 says the sync was asked for: when it could not be, the
      // generic error, as «Sincronizar ahora» answers.
      if (!(await requestDriveSyncNow(assembly.id))) {
        fail(503, "No se ha podido pedir la copia en Drive");
      }
      fail(
        409,
        "La copia en Drive aún tiene que retirar los documentos de esta asamblea",
        { reason: DRIVE_COPY_PENDING_REASON },
      );
    }
    throwAssemblyMutationError("assemblies.delete", error, event);
  }
});
