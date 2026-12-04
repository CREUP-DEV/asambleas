import { defineEventHandler } from "h3";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import type { AssemblyDriveDto } from "~~/shared/types/api";
import { driveBindSchema } from "~~/shared/utils/schemas/assembly";
import { readBodyWith } from "../../../../utils/core/http";
import { requireCan } from "../../../../utils/domain/actor";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";
import { throwMutationError } from "../../../../utils/errors";
import { enqueueDriveSync } from "../../../../utils/drive/queue";
import { bindAssemblyDrive } from "../../../../utils/drive/service";

/**
 * Binds the assembly to its folder in the shared drive (`folder`: its link
 * or id) and queues a sync. 409 `drive_unconfigured` without the server's
 * Drive account, `stale_write` when `boundAt` is not the binding stored;
 * 422 `drive_folder_not_found` or `drive_folder_outside`; 502
 * `drive_unavailable` when Google fails. Audit `drive.bind`.
 */
export default defineEventHandler(async (event): Promise<AssemblyDriveDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  const body = await readBodyWith(event, driveBindSchema);
  try {
    const drive = await bindAssemblyDrive(actor, assembly, body, event);
    await enqueueDriveSync(assembly.id);
    return drive;
  } catch (error) {
    throwMutationError("drive.bind", error, event);
  }
});
