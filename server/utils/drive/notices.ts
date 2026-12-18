import { and, eq, gt, isNotNull, lte } from "drizzle-orm";
import { db } from "../../db";
import { assemblies, driveAssemblies } from "../../db/schema";
import {
  DRIVE_FAILING_NOTICE_MS,
  DRIVE_FAILING_NOTICE_TYPE,
} from "../../../shared/constants/drive";
import type { MeWorkNewsDto } from "../../../shared/types/api";
import { canManageAssemblies, type Actor } from "../domain/actor";
import { assemblyRef } from "../domain/workRefs";
import { canSeeAssembly } from "../domain/visibility";
import { readDriveConfig } from "./config";

/**
 * «Avisos» for whoever manages assemblies: each bound assembly whose copy in
 * Drive has failed for over an hour (`failing_since`), closed ones
 * included, since the copy runs for them too. Read from the binding's state
 * when the notices are read, never stored nor an event (an event would
 * queue a sync by itself): the row goes once a sync finishes. It counts as
 * new from the hour on (`visibleAt`), once per run of failures (its id
 * carries when they began), never again on each retry. Nothing without
 * the server's Drive account, whose stale failures nothing would retry.
 */
export async function loadDriveNotices(
  actor: Actor,
  now: Date,
): Promise<MeWorkNewsDto[]> {
  if (!canManageAssemblies(actor) || !readDriveConfig()) return [];
  const since = new Date(now.getTime() - DRIVE_FAILING_NOTICE_MS);
  const rows = await db
    .select({
      assembly: assemblies,
      failingSince: driveAssemblies.failingSince,
      lastError: driveAssemblies.lastError,
    })
    .from(driveAssemblies)
    .innerJoin(assemblies, eq(assemblies.id, driveAssemblies.assemblyId))
    .where(
      and(
        gt(driveAssemblies.failures, 0),
        isNotNull(driveAssemblies.failingSince),
        lte(driveAssemblies.failingSince, since),
      ),
    );
  return rows
    .filter((row) => canSeeAssembly(actor, row.assembly))
    .map((row) => driveFailingNotice(row));
}

export function driveFailingNotice(row: {
  assembly: Parameters<typeof assemblyRef>[0];
  failingSince: Date | null;
  lastError: string | null;
}): MeWorkNewsDto {
  const failingSince = row.failingSince!;
  return {
    id: `drive:${row.assembly.id}:${failingSince.toISOString()}`,
    assembly: assemblyRef(row.assembly),
    document: null,
    amendment: null,
    ownAmendment: false,
    type: DRIVE_FAILING_NOTICE_TYPE,
    by: null,
    value: row.lastError,
    at: failingSince.toISOString(),
    visibleAt: new Date(
      failingSince.getTime() + DRIVE_FAILING_NOTICE_MS,
    ).toISOString(),
  };
}
