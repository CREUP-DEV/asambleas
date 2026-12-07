import { defineEventHandler } from "h3";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import type { AssemblyDriveDto } from "~~/shared/types/api";
import { driveBindSchema } from "~~/shared/utils/schemas/assembly";
import { readBodyWith } from "../../../../utils/core/http";
import { requireCan } from "../../../../utils/domain/actor";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";
import { throwMutationError } from "../../../../utils/errors";
import { requestDriveSyncNow } from "../../../../utils/drive/queue";
import { bindAssemblyDrive } from "../../../../utils/drive/service";

/**
 * Binds the assembly to its folder in the shared drive (`folder`: its link
 * or id) and queues a sync to run now (requestDriveSyncNow; one that could
 * not be queued comes with the hourly check, as the binding stands). 409 `drive_unconfigured` without the server's
 * Drive account, `stale_write` when `boundAt` is not the binding stored,
 * `drive_folder_bound` when another assembly is bound to the folder
 * (`data.holder`: its number and type); 422
 * `drive_folder_not_found`, `drive_folder_outside` or
 * `drive_folder_not_assembly` (`data.kind`: not an assembly's own folder);
 * 502 `drive_unavailable` when Google fails. Audit `drive.bind`.
 */
export default defineEventHandler(async (event): Promise<AssemblyDriveDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  const body = await readBodyWith(event, driveBindSchema);
  try {
    const drive = await bindAssemblyDrive(actor, assembly, body, event);
    await requestDriveSyncNow(assembly.id);
    return drive;
  } catch (error) {
    throwMutationError("drive.bind", error, event);
  }
});
