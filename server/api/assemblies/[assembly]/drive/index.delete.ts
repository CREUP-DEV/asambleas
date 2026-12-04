import { defineEventHandler } from "h3";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import type { AssemblyDriveDto } from "~~/shared/types/api";
import { driveUnbindQuerySchema } from "~~/shared/utils/schemas/assembly";
import { readQueryWith } from "../../../../utils/core/http";
import { requireCan } from "../../../../utils/domain/actor";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";
import { throwMutationError } from "../../../../utils/errors";
import { unbindAssemblyDrive } from "../../../../utils/drive/service";

/**
 * Stops the copy of the assembly in Drive. What it put there stays.
 * `?boundAt=` is the binding the page read: 409 `stale_write` when another
 * was made since. Audit `drive.unbind`.
 */
export default defineEventHandler(async (event): Promise<AssemblyDriveDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  const query = await readQueryWith(event, driveUnbindQuerySchema);
  try {
    return await unbindAssemblyDrive(actor, assembly.id, query, event);
  } catch (error) {
    throwMutationError("drive.unbind", error, event);
  }
});
