import { createError, type H3Event } from "h3";
import { and, asc, count, eq, sql } from "drizzle-orm";
import type { z } from "zod/v4";
import { AUDIT_ACTIONS } from "~~/shared/constants/activity";
import { DEFAULT_ASSEMBLY_SETTINGS } from "~~/shared/constants/domain";
import {
  ASSEMBLY_TYPE_LOCKED_REASON,
  DRIVE_COPY_PENDING_REASON,
} from "~~/shared/constants/errorReasons";
import type { AssemblyDto } from "~~/shared/types/api";
import { defaultMilestones } from "~~/shared/utils/calendar";
import type {
  assemblyCreateBodySchema,
  assemblyUpdateBodySchema,
  calendarBodySchema,
} from "~~/shared/utils/schemas/assembly";
import { buildAssemblySlug } from "~~/shared/utils/slug";
import { db } from "../../db";
import {
  agendaItems,
  assemblies,
  assemblyMilestones,
  documents,
  events,
  seatingPlans,
} from "../../db/schema";
import { fail } from "../core/http";
import { requestDriveSyncNow } from "../drive/queue";
import { driveRetractionPending } from "../drive/service";
import { removeAssemblyPackages } from "../export/package/storage";
import {
  buildOptimisticLockCondition,
  staleWriteError,
} from "../optimisticLock";
import { removeSeatingPlanImages } from "../seating/images";
import type { Actor } from "./actor";
import { lockAssembly } from "./agendaWrites";
import { removeAllSigningFiles } from "./agreementsSignedFile";
import {
  assemblyNumberTaken,
  assertDateRange,
  findAssemblyByTypeNumber,
  insertMilestones,
  loadAssemblyDto,
  throwAssemblyMutationError,
  type AssemblyRow,
} from "./assemblies";
import { recordAudit } from "./audit";
import { loadCalendarRules } from "./calendarRulesStore";
import { diffChanges } from "./changes";
import { previousConvocationFiles, removeConvocationPdf } from "./convocation";
import { removeImageFiles } from "./documentImages";
import {
  assemblyDocumentFiles,
  assemblySettings,
  loadMilestones,
  removeStoredPdf,
} from "./documents";
import { recordEvent, type Executor } from "./events";
import { clearLateOnAssemblyDeadline } from "./lateOnExtension";

/*
 * The writes of an assembly itself (ARQ-12): create, edit, its calendar and
 * the deletion of a draft, each in its own transaction with its event (and
 * the deletion's audit row). The routes authorize, read the body and
 * answer. Kept apart from assemblies.ts, which reads and shapes.
 */

type AssemblyCreateBody = z.output<typeof assemblyCreateBodySchema>;
type AssemblyUpdateBody = z.output<typeof assemblyUpdateBodySchema>;
type CalendarBody = z.output<typeof calendarBodySchema>;

/**
 * Creates a draft assembly and, unless told not to, its default calendar
 * from the calendar rules of its type.
 */
export async function createAssembly(
  actor: Actor,
  body: AssemblyCreateBody,
): Promise<AssemblyDto> {
  const startDate = new Date(body.startDate);
  const endDate = new Date(body.endDate);

  const assemblyId = await db.transaction(async (tx) => {
    if (await findAssemblyByTypeNumber(tx, body.type, body.number)) {
      assemblyNumberTaken();
    }

    const [created] = await tx
      .insert(assemblies)
      .values({
        number: body.number,
        type: body.type,
        status: "draft",
        startDate,
        endDate,
        location: body.location,
        settings: { ...DEFAULT_ASSEMBLY_SETTINGS },
      })
      .returning({ id: assemblies.id });
    if (!created) {
      throw createError({
        statusCode: 500,
        message: "No se pudo crear la asamblea",
      });
    }

    const applyDefaults = body.applyDefaultCalendar !== false;
    if (applyDefaults) {
      await insertMilestones(
        tx,
        created.id,
        defaultMilestones(await loadCalendarRules(tx, body.type), startDate),
      );
    }

    await recordEvent(tx, {
      assemblyId: created.id,
      entityType: "assembly",
      entityId: created.id,
      type: "assembly_created",
      payload: {
        number: body.number,
        type: body.type,
        defaultCalendar: applyDefaults,
      },
      actor,
    });
    return created.id;
  });

  return await loadAssemblyDto(db, actor, assemblyId);
}

/** Edits the assembly. Settings are merged over the stored ones. */
export async function updateAssembly(
  actor: Actor,
  assembly: AssemblyRow,
  body: AssemblyUpdateBody,
): Promise<AssemblyDto> {
  const { updatedAt, settings, startDate, endDate, ...fields } = body;

  // Whether closing needs the acta de acuerdos voted depends on the type
  // (art. 29.2 RFAG): it is frozen from the session on, so it cannot be
  // switched to close without it and back (user's decision of 2026-12-09).
  // A status change bumps updatedAt, so the optimistic lock below refuses
  // an edit read before the session started.
  if (
    fields.type !== undefined &&
    fields.type !== assembly.type &&
    (assembly.status === "in_session" || assembly.status === "closed")
  ) {
    fail(
      409,
      "El tipo de la asamblea no se cambia en sesión ni una vez terminada",
      { reason: ASSEMBLY_TYPE_LOCKED_REASON },
    );
  }

  const nextStart = startDate ? new Date(startDate) : assembly.startDate;
  const nextEnd = endDate ? new Date(endDate) : assembly.endDate;
  assertDateRange(nextStart, nextEnd);

  const values: Partial<typeof assemblies.$inferInsert> = {
    ...Object.fromEntries(
      Object.entries(fields).filter(([, value]) => value !== undefined),
    ),
    ...(startDate ? { startDate: nextStart } : {}),
    ...(endDate ? { endDate: nextEnd } : {}),
    ...(settings
      ? { settings: { ...assemblySettings(assembly), ...settings } }
      : {}),
  };
  const changed = Object.keys(values);
  // What really changed, per field and per setting (the stored values are
  // the ones the optimistic lock below guarantees).
  const { settings: nextSettings, ...scalars } = values;
  const changes = {
    ...diffChanges(assembly, scalars),
    ...(nextSettings
      ? diffChanges(assemblySettings(assembly), nextSettings, {
          prefix: "settings.",
        })
      : {}),
  };

  await db.transaction(async (tx) => {
    const nextType = values.type ?? assembly.type;
    const nextNumber = values.number ?? assembly.number;
    if (
      (nextType !== assembly.type || nextNumber !== assembly.number) &&
      (await findAssemblyByTypeNumber(tx, nextType, nextNumber, assembly.id))
    ) {
      assemblyNumberTaken();
    }

    const [row] = await tx
      .update(assemblies)
      // An empty patch still bumps updatedAt, which keeps the lock honest.
      .set({ ...values, updatedAt: sql`now()` })
      .where(
        and(
          eq(assemblies.id, assembly.id),
          buildOptimisticLockCondition(assemblies.updatedAt, updatedAt),
        ),
      )
      .returning({ id: assemblies.id });
    if (!row) {
      throw staleWriteError(
        "La asamblea ha cambiado mientras la editabas. Recarga e inténtalo de nuevo",
      );
    }

    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "assembly",
      entityId: assembly.id,
      type: "assembly_updated",
      payload: { fields: changed, changes },
      actor,
    });
  });

  return await loadAssemblyDto(db, actor, assembly.id);
}

/**
 * Upserts the listed milestones (a null date deletes one). Milestones that
 * are not listed stay as they are. The agenda turns final on its own when
 * the `agenda_final` date comes (agendaFinalSince), so moving that date is
 * how it is brought forward or put off.
 */
export async function updateCalendar(
  actor: Actor,
  assembly: AssemblyRow,
  body: CalendarBody,
): Promise<AssemblyDto> {
  await db.transaction(async (tx) => {
    await lockAssembly(tx, assembly.id);
    const updated: string[] = [];
    const removed: string[] = [];
    // Date and note of each listed milestone before and after, for the
    // history ("key" and "key.note"); the assembly lock keeps them still.
    const stored = new Map(
      (
        await tx
          .select({
            key: assemblyMilestones.key,
            at: assemblyMilestones.at,
            note: assemblyMilestones.note,
          })
          .from(assemblyMilestones)
          .where(eq(assemblyMilestones.assemblyId, assembly.id))
      ).map((row) => [row.key, row]),
    );
    const before: Record<string, Date | string | null> = {};
    const after: Record<string, Date | string | null> = {};

    for (const milestone of body.milestones) {
      const previous = stored.get(milestone.key);
      before[milestone.key] = previous?.at ?? null;
      before[`${milestone.key}.note`] = previous?.note ?? null;
      after[milestone.key] =
        milestone.at === null ? null : new Date(milestone.at);
      after[`${milestone.key}.note`] =
        milestone.at === null
          ? null
          : milestone.note === undefined
            ? (previous?.note ?? null)
            : milestone.note;

      if (milestone.at === null) {
        const rows = await tx
          .delete(assemblyMilestones)
          .where(
            and(
              eq(assemblyMilestones.assemblyId, assembly.id),
              eq(assemblyMilestones.key, milestone.key),
            ),
          )
          .returning({ id: assemblyMilestones.id });
        if (rows.length > 0) removed.push(milestone.key);
        continue;
      }
      const at = new Date(milestone.at);
      const note = milestone.note === undefined ? {} : { note: milestone.note };
      await tx
        .insert(assemblyMilestones)
        .values({ assemblyId: assembly.id, key: milestone.key, at, ...note })
        .onConflictDoUpdate({
          target: [assemblyMilestones.assemblyId, assemblyMilestones.key],
          set: { at, ...note },
        });
      updated.push(milestone.key);
    }

    // An extended amendment deadline puts the late amendments of the
    // documents that follow it back on time (ENM-10).
    if (
      updated.includes("amendments_close") ||
      removed.includes("amendments_close")
    ) {
      const previousClose = before.amendments_close;
      await clearLateOnAssemblyDeadline(tx, {
        actor,
        assembly,
        milestones: await loadMilestones(tx, assembly.id),
        previousClose: previousClose ? new Date(previousClose) : null,
      });
    }

    if (updated.length > 0 || removed.length > 0) {
      await recordEvent(tx, {
        assemblyId: assembly.id,
        entityType: "assembly",
        entityId: assembly.id,
        type: "calendar_updated",
        payload: { updated, removed, changes: diffChanges(before, after) },
        actor,
      });
    }
  });

  return await loadAssemblyDto(db, actor, assembly.id);
}

/** Most events copied into the deletion's audit row (drafts hold few). */
const DELETED_EVENTS_LIMIT = 1_000;

/**
 * What survives a draft assembly in its `assembly.delete` row: the events
 * cascade away with it, so a compact copy of them (no payloads) and the
 * counts of what it held go into `before`.
 */
export async function deletedAssemblyTrace(tx: Executor, assemblyId: string) {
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
 *
 * The request's `event` goes to the audit row and to the error log
 * (throwAssemblyMutationError), as when it lived in the route.
 */
export async function deleteAssembly(
  event: H3Event,
  actor: Actor,
  assembly: AssemblyRow,
): Promise<{ success: true }> {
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
      if (await driveRetractionPending(tx, assembly.id)) {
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
}
