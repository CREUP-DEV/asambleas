import { readBodyWith } from "../../../utils/core/http";
import { createError, defineEventHandler } from "h3";
import { and, eq } from "drizzle-orm";
import type { AssemblyDto } from "~~/shared/types/api";
import { ASSEMBLY_STATUS_TRANSITIONS } from "~~/shared/constants/domain";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { assemblyStatusBodySchema } from "~~/shared/utils/schemas/assembly";
import { db } from "../../../db";
import { assemblies } from "../../../db/schema";
import { requireCan } from "../../../utils/domain/actor";
import {
  assertAgreementsRecordVoted,
  endRecess,
  ensureLiveState,
  loadAssemblyDto,
  throwAssemblyMutationError,
} from "../../../utils/domain/assemblies";
import { recordEvent } from "../../../utils/domain/events";
import { markOnScreenAtOpen } from "../../../utils/domain/sessionProgress";
import { closeSpeakingTurns } from "../../../utils/domain/speakers";
import {
  buildOptimisticLockCondition,
  staleWriteError,
} from "../../../utils/optimisticLock";
import { resolveAssemblyRoute } from "../../../utils/domain/assemblyRoute";

/** Moves the assembly along ASSEMBLY_STATUS_TRANSITIONS. */
export default defineEventHandler(async (event): Promise<AssemblyDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  const body = await readBodyWith(event, assemblyStatusBodySchema);

  if (!ASSEMBLY_STATUS_TRANSITIONS[assembly.status].includes(body.status)) {
    throw createError({
      statusCode: 409,
      message: "Ese cambio de estado no está permitido",
    });
  }

  try {
    await db.transaction(async (tx) => {
      const [row] = await tx
        .update(assemblies)
        .set({ status: body.status })
        .where(
          and(
            eq(assemblies.id, assembly.id),
            eq(assemblies.status, assembly.status),
            buildOptimisticLockCondition(assemblies.updatedAt, body.updatedAt),
          ),
        )
        .returning({ id: assemblies.id });
      if (!row) {
        throw staleWriteError(
          "La asamblea ha cambiado mientras la editabas. Recarga e inténtalo de nuevo",
        );
      }

      // An in-person assembly finishes only with its acta de acuerdos voted
      // (RFAG art. 29.2, user's decision of 2026-12-09); suspending it
      // (back to convened) never asks. Read after the UPDATE, which holds
      // the assembly's row: a final vote and its annulment take its share
      // lock first, so neither lands between this check and the commit.
      // No override, for admins either.
      if (assembly.status === "in_session" && body.status === "closed") {
        await assertAgreementsRecordVoted(tx, assembly);
      }

      if (body.status === "in_session") {
        await ensureLiveState(tx, assembly.id, actor.user.id);
        // Resuming with something on screen presents it (sessionProgress.ts).
        await markOnScreenAtOpen(tx, assembly.id, actor);
      }
      // Nobody keeps the floor once the assembly closes: the turns could not
      // be ended afterwards (closed assemblies refuse speakers writes).
      if (body.status === "closed") {
        await closeSpeakingTurns(tx, assembly.id, actor);
      }
      // Adjourned or closed: a recess ends with the session.
      if (assembly.status === "in_session" && body.status !== "in_session") {
        await endRecess(tx, assembly.id, actor);
      }

      await recordEvent(tx, {
        assemblyId: assembly.id,
        entityType: "assembly",
        entityId: assembly.id,
        type: "assembly_status_changed",
        payload: { from: assembly.status, to: body.status },
        actor,
      });
    });

    return await loadAssemblyDto(actor, assembly.id);
  } catch (error) {
    throwAssemblyMutationError("assemblies.status", error, event);
  }
});
