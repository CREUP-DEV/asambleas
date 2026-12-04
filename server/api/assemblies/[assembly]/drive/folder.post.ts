import { defineEventHandler } from "h3";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import type { AssemblyDriveFolderResultDto } from "~~/shared/types/api";
import { driveFolderCreateSchema } from "~~/shared/utils/schemas/assembly";
import { readBodyWith } from "../../../../utils/core/http";
import { requireCan } from "../../../../utils/domain/actor";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";
import { throwMutationError } from "../../../../utils/errors";
import { enqueueDriveSync } from "../../../../utils/drive/queue";
import { createAssemblyDriveFolder } from "../../../../utils/drive/service";

/**
 * «Crear la carpeta»: the assembly's own folder, inside its type's folder at
 * the drive's top, found (number and type match) or made as `name`, then
 * bound, and a sync queued. 409 `drive_unconfigured`, `stale_write` or
 * `drive_folder_ambiguous` (`data.names`); 422 `drive_folder_name_invalid`
 * or `drive_type_folder_missing`; 502 `drive_unavailable` when Google fails
 * or a make asked for a moment ago got no answer. Audit
 * `drive.folder_create` when made, and `drive.bind`.
 */
export default defineEventHandler(
  async (event): Promise<AssemblyDriveFolderResultDto> => {
    const { actor, assembly } = await resolveAssemblyRoute(event);
    requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
    const body = await readBodyWith(event, driveFolderCreateSchema);
    try {
      const result = await createAssemblyDriveFolder(
        actor,
        assembly,
        body,
        event,
      );
      await enqueueDriveSync(assembly.id);
      return result;
    } catch (error) {
      throwMutationError("drive.folder_create", error, event);
    }
  },
);
