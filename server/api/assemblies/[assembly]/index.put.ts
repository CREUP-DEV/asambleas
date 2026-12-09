import { fail, readBodyWith } from "../../../utils/core/http";
import { ASSEMBLY_TYPE_LOCKED_REASON } from "~~/shared/constants/errorReasons";
import { defineEventHandler } from "h3";
import { and, eq, sql } from "drizzle-orm";
import type { AssemblyDto } from "~~/shared/types/api";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { assemblyUpdateBodySchema } from "~~/shared/utils/schemas/assembly";
import { db } from "../../../db";
import { assemblies } from "../../../db/schema";
import { requireCan } from "../../../utils/domain/actor";
import {
  assertDateRange,
  findAssemblyByTypeNumber,
  loadAssemblyDto,
  assemblyNumberTaken,
  throwAssemblyMutationError,
} from "../../../utils/domain/assemblies";
import { diffChanges } from "../../../utils/domain/changes";
import { assemblySettings } from "../../../utils/domain/documents";
import { recordEvent } from "../../../utils/domain/events";
import {
  buildOptimisticLockCondition,
  staleWriteError,
} from "../../../utils/optimisticLock";
import { resolveAssemblyRoute } from "../../../utils/domain/assemblyRoute";

/** Edits the assembly. Settings are merged over the stored ones. */
export default defineEventHandler(async (event): Promise<AssemblyDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  const { updatedAt, settings, startDate, endDate, ...fields } =
    await readBodyWith(event, assemblyUpdateBodySchema);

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

  try {
    await db.transaction(async (tx) => {
      const nextType = values.type ?? assembly.type;
      const nextNumber = values.number ?? assembly.number;
      if (
        (nextType !== assembly.type || nextNumber !== assembly.number) &&
        (await findAssemblyByTypeNumber(nextType, nextNumber, tx, assembly.id))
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

    return await loadAssemblyDto(actor, assembly.id);
  } catch (error) {
    throwAssemblyMutationError("assemblies.update", error, event);
  }
});
