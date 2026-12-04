import { defineEventHandler } from "h3";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import type { AssemblyDriveDto } from "~~/shared/types/api";
import { requireCan } from "../../../../utils/domain/actor";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";
import { throwMutationError } from "../../../../utils/errors";
import { unbindAssemblyDrive } from "../../../../utils/drive/service";

/**
 * Stops the copy of the assembly in Drive. What it put there stays.
 * Audit `drive.unbind`.
 */
export default defineEventHandler(async (event): Promise<AssemblyDriveDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  try {
    return await unbindAssemblyDrive(actor, assembly.id, event);
  } catch (error) {
    throwMutationError("drive.unbind", error, event);
  }
});
