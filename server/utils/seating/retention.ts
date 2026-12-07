import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { PgBoss } from "pg-boss";
import { db } from "../../db";
import {
  assemblies,
  events,
  seatingPeople,
  seatingPlans,
} from "../../db/schema";
import { SEATING_PHOTO_RETENTION_DAYS } from "../../../shared/constants/domain";
import { ASSEMBLY_TIME_ZONE } from "../../../shared/utils/calendar";
import { logError, logInfo } from "../core/logger";
import { keepUpdatedAt } from "../optimisticLock";
import { shareLockAssembly } from "../domain/documents";
import { recordEvent, type Executor } from "../domain/events";
import { sweepSeatingPhotoFiles } from "./images";

/**
 * The retention of the room's attendee photos (docs/seating-plan.md,
 * section 6): SEATING_PHOTO_RETENTION_DAYS after the assembly closed, the
 * cached `photo-*` files of its plan are deleted and `photo_file` cleared,
 * and the plan is stamped (`photos_removed_at`) so that neither a sync nor a
 * queued job fetches or names a photo of it again, even if the assembly
 * reopens. Logos, names and the plan itself stay as the record of the room.
 * Every run clears again, before its sweep, any `photo_file` a stamped plan
 * names: only the previous release, back after `rollback.sh --force`, can
 * fetch one (it does not read the stamp), and no row may name a file the
 * sweep deletes.
 *
 * The close is the latest `assembly_status_changed` to `closed`, counted
 * only while the assembly is still closed (a reopened one is not due, and
 * closing it again starts the days again); an assembly closed without the
 * event (a seed, a load) counts from its `end_date`. A plan read from
 * another assembly (`sourceAssemblyId`) follows its own assembly's close.
 */

export const SEATING_PHOTO_RETENTION_QUEUE = "seating-photo-retention";
/** 04:30 Madrid time, before the images' clean-up and the Intranet jobs. */
const SEATING_PHOTO_RETENTION_CRON = "30 4 * * *";
export { SEATING_PHOTO_RETENTION_DAYS };

/** Whether the photos of an assembly closed at `closedAt` (else ended at `endDate`) are due. */
export function seatingPhotosDue(
  closedAt: Date | null,
  endDate: Date,
  now: Date,
): boolean {
  return (
    (closedAt ?? endDate).getTime() <=
    now.getTime() - SEATING_PHOTO_RETENTION_DAYS * 86_400_000
  );
}

/** When the assembly was last closed (its status event), or null. */
async function loadLatestClose(
  executor: Executor,
  assemblyId: string,
): Promise<Date | null> {
  const [row] = await executor
    .select({ at: events.createdAt })
    .from(events)
    .where(
      and(
        eq(events.assemblyId, assemblyId),
        eq(events.type, "assembly_status_changed"),
        sql`${events.payload}->>'to' = 'closed'`,
      ),
    )
    .orderBy(desc(events.createdAt))
    .limit(1);
  return row?.at ?? null;
}

/**
 * Stamps one plan and clears its people's photo files, under the
 * assembly's row FOR SHARE (no status change meanwhile) and the plan FOR
 * UPDATE (a claim of the image worker waits, then sees the stamp), having
 * checked again that it is due. How many rows lost their photo, or null
 * when the plan is no longer due. The files go with the sweep.
 */
export async function retireSeatingPlanPhotos(
  planId: string,
  assemblyId: string,
  now: Date,
): Promise<number | null> {
  return db.transaction(async (tx) => {
    const assembly = await shareLockAssembly(tx, assemblyId);
    if (assembly?.status !== "closed") return null;
    const [plan] = await tx
      .select({
        photosRemovedAt: seatingPlans.photosRemovedAt,
        endDate: assemblies.endDate,
      })
      .from(seatingPlans)
      .innerJoin(assemblies, eq(assemblies.id, seatingPlans.assemblyId))
      .where(eq(seatingPlans.id, planId))
      .for("update", { of: seatingPlans });
    if (!plan || plan.photosRemovedAt) return null;
    const closedAt = await loadLatestClose(tx, assemblyId);
    if (!seatingPhotosDue(closedAt, plan.endDate, now)) return null;

    await tx
      .update(seatingPlans)
      .set({ photosRemovedAt: now })
      .where(eq(seatingPlans.id, planId));
    // A plan that never cached a photo (people added by hand, every fetch
    // failed) is stamped all the same, so nothing fetches one later.
    return clearPlanPhotoFiles(tx, planId, assemblyId);
  });
}

/**
 * Clears the photo file every person of the plan names, keeping the lock
 * tokens (a file going is no edit anyone made), and records
 * `seating_photos_removed` with the count (never a name, no actor) only
 * when some row lost one: Activity records no removal that did not happen.
 * The caller holds the plan FOR UPDATE.
 */
async function clearPlanPhotoFiles(
  tx: Executor,
  planId: string,
  assemblyId: string,
): Promise<number> {
  const cleared = await tx
    .update(seatingPeople)
    .set({
      photoFile: null,
      updatedAt: keepUpdatedAt(seatingPeople.updatedAt),
    })
    .where(
      and(eq(seatingPeople.planId, planId), isNotNull(seatingPeople.photoFile)),
    )
    .returning({ id: seatingPeople.id });
  if (cleared.length > 0) {
    await recordEvent(tx, {
      assemblyId,
      entityType: "seating",
      entityId: planId,
      type: "seating_photos_removed",
      payload: { photos: cleared.length },
      actor: null,
    });
  }
  return cleared.length;
}

/**
 * Clears again the photo files the people of a plan already stamped name,
 * under the plan FOR UPDATE, having checked the stamp: only the previous
 * release, back after `rollback.sh --force`, fetches a photo of a stamped
 * plan (it neither reads the stamp nor refuses the claim), and the sweep
 * that follows deletes those files. It takes the assembly's row FOR SHARE
 * first, as every seating write does (lock order: the assembly, then the
 * plan; the event it records locks that row too, and the other order could
 * deadlock with deleting the assembly), without reading its status: the
 * stamp holds whatever the status. How many rows lost their photo.
 */
export async function clearRefetchedSeatingPhotos(
  planId: string,
  assemblyId: string,
): Promise<number> {
  return db.transaction(async (tx) => {
    // Its answer is not read: a deleted assembly leaves no plan to find.
    await shareLockAssembly(tx, assemblyId);
    const [plan] = await tx
      .select({ photosRemovedAt: seatingPlans.photosRemovedAt })
      .from(seatingPlans)
      .where(eq(seatingPlans.id, planId))
      .for("update");
    if (!plan?.photosRemovedAt) return 0;
    return clearPlanPhotoFiles(tx, planId, assemblyId);
  });
}

export interface SeatingPhotoRetentionResult {
  /** Plans stamped by this run. */
  plans: number;
  /** Rows of the plans stamped by this run whose photo file was cleared. */
  photos: number;
  /**
   * Rows of plans stamped by an earlier run that named a photo again (the
   * previous release fetched it after a rollback), cleared by this run.
   */
  recleared: number;
  /** Files deleted from disk. */
  files: number;
}

/**
 * One run: retires every plan now due, clears again the photo files any
 * plan stamped earlier names (`clearRefetchedSeatingPhotos`), then sweeps
 * the folder of every retired plan (the ones of earlier runs too, so a file
 * a failed unlink or a late job left goes the next day), except a plan whose
 * clearing failed, so no row names a file the sweep deleted. Throws after
 * the sweep if a plan failed, so pg-boss tries again.
 */
export async function removeDueSeatingPhotos(
  now = new Date(),
): Promise<SeatingPhotoRetentionResult> {
  const candidates = await db
    .select({
      planId: seatingPlans.id,
      assemblyId: seatingPlans.assemblyId,
      endDate: assemblies.endDate,
    })
    .from(seatingPlans)
    .innerJoin(assemblies, eq(assemblies.id, seatingPlans.assemblyId))
    .where(
      and(
        isNull(seatingPlans.photosRemovedAt),
        eq(assemblies.status, "closed"),
      ),
    );

  let plans = 0;
  let photos = 0;
  let failure: unknown = null;
  for (const candidate of candidates) {
    try {
      const closedAt = await loadLatestClose(db, candidate.assemblyId);
      if (!seatingPhotosDue(closedAt, candidate.endDate, now)) continue;
      const cleared = await retireSeatingPlanPhotos(
        candidate.planId,
        candidate.assemblyId,
        now,
      );
      if (cleared === null) continue;
      plans += 1;
      photos += cleared;
    } catch (error) {
      logError("seating.retention", error, { action: "retire" });
      failure ??= error;
    }
  }

  // Only the stamped plans where some row names a photo: a usual day opens
  // no transaction here.
  const refetched = await db
    .selectDistinct({
      planId: seatingPlans.id,
      assemblyId: seatingPlans.assemblyId,
    })
    .from(seatingPeople)
    .innerJoin(seatingPlans, eq(seatingPlans.id, seatingPeople.planId))
    .where(
      and(
        isNotNull(seatingPlans.photosRemovedAt),
        isNotNull(seatingPeople.photoFile),
      ),
    );
  let recleared = 0;
  const unswept = new Set<string>();
  for (const plan of refetched) {
    try {
      recleared += await clearRefetchedSeatingPhotos(
        plan.planId,
        plan.assemblyId,
      );
    } catch (error) {
      logError("seating.retention", error, { action: "reclear" });
      failure ??= error;
      unswept.add(plan.planId);
    }
  }

  const retired = await db
    .select({ id: seatingPlans.id })
    .from(seatingPlans)
    .where(isNotNull(seatingPlans.photosRemovedAt));
  let files = 0;
  for (const plan of retired) {
    if (unswept.has(plan.id)) continue;
    files += await sweepSeatingPhotoFiles(plan.id);
  }

  const result = { plans, photos, recleared, files };
  logInfo("seating.retention", { ...result });
  if (failure) throw failure;
  return result;
}

/**
 * Creates the queue (idempotent, on every boot), schedules the retention
 * daily and starts its worker. Registered by
 * server/plugins/seating-photo-retention.ts.
 */
export async function setupSeatingPhotoRetentionSchedule(
  boss: Pick<PgBoss, "createQueue" | "schedule" | "work">,
): Promise<void> {
  await boss.createQueue(SEATING_PHOTO_RETENTION_QUEUE, {
    retryLimit: 2,
    retryDelay: 600,
    expireInSeconds: 30 * 60,
    deleteAfterSeconds: 30 * 24 * 3600,
  });
  await boss.schedule(
    SEATING_PHOTO_RETENTION_QUEUE,
    SEATING_PHOTO_RETENTION_CRON,
    null,
    {
      tz: ASSEMBLY_TIME_ZONE,
      // A server that was down at 04:30 runs it once when it comes back.
      missed: "once",
    },
  );
  await boss.work<unknown>(
    SEATING_PHOTO_RETENTION_QUEUE,
    { batchSize: 1, pollingIntervalSeconds: 60 },
    async () => {
      await removeDueSeatingPhotos();
    },
  );
}
