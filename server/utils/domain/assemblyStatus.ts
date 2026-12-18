import { createError } from "h3";
import { and, eq } from "drizzle-orm";
import { ASSEMBLY_STATUS_TRANSITIONS } from "~~/shared/constants/domain";
import type { AssemblyStatusBody } from "~~/shared/types/api";
import { db } from "../../db";
import { assemblies } from "../../db/schema";
import type { Actor } from "./actor";
import {
  assertAgreementsRecordVoted,
  endRecess,
  type AssemblyRow,
} from "./assemblies";
import { recordEvent } from "./events";
import { ensureLiveState } from "./liveStateWrites";
import { markOnScreenAtOpen } from "./sessionProgress";
import { closeSpeakingTurns } from "./speakers";
import {
  buildOptimisticLockCondition,
  staleWriteError,
} from "../optimisticLock";

/**
 * Moves the assembly along ASSEMBLY_STATUS_TRANSITIONS (PUT
 * .../status): opens, suspends or closes the session, with what each move
 * does to the room in the same transaction. Out of the route (ARQ-12) so
 * whoever adds an effect to opening or closing finds it with the rest of
 * the session's rules. The caller authorizes and reads the body; a refusal
 * is an h3 error (409 for a transition not allowed or a stale write).
 */
export async function changeAssemblyStatus(
  actor: Actor,
  assembly: Pick<AssemblyRow, "id" | "type" | "status">,
  body: AssemblyStatusBody,
): Promise<void> {
  if (!ASSEMBLY_STATUS_TRANSITIONS[assembly.status].includes(body.status)) {
    throw createError({
      statusCode: 409,
      message: "Ese cambio de estado no está permitido",
    });
  }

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
}
