import { defineEventHandler } from "h3";
import { AUDIT_ACTIONS } from "~~/shared/constants/activity";
import { DRIVE_UNCONFIGURED_REASON } from "~~/shared/constants/errorReasons";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import type { AssemblyDriveDto } from "~~/shared/types/api";
import { db } from "../../../../db";
import { fail } from "../../../../utils/core/http";
import { requireCan } from "../../../../utils/domain/actor";
import { recordAudit } from "../../../../utils/domain/audit";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";
import { readDriveConfig } from "../../../../utils/drive/config";
import { enqueueDriveSync } from "../../../../utils/drive/queue";
import { loadAssemblyDrive } from "../../../../utils/drive/service";

/**
 * Queues a sync of the assembly now, besides the ones changes queue. 409
 * `drive_unconfigured` without the server's Drive account; an assembly
 * not bound answers its status, with nothing queued. Audit
 * `drive.sync_request`.
 */
export default defineEventHandler(async (event): Promise<AssemblyDriveDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  if (!readDriveConfig()) {
    fail(409, "La copia en Drive no está configurada en este servidor", {
      reason: DRIVE_UNCONFIGURED_REASON,
    });
  }
  const drive = await loadAssemblyDrive(assembly.id);
  if (!drive.bound) return drive;
  await recordAudit(db, {
    event,
    actor,
    action: AUDIT_ACTIONS.DRIVE_SYNC_REQUEST,
    targetType: "assembly",
    targetId: assembly.id,
    assemblyId: assembly.id,
  });
  await enqueueDriveSync(assembly.id);
  return drive;
});
