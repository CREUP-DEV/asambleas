import { defineEventHandler } from "h3";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import type { AssemblyDrivePreviewDto } from "~~/shared/types/api";
import { requireCan } from "../../../../utils/domain/actor";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";
import { previewAssemblyDrive } from "../../../../utils/drive/service";

/**
 * What a sync of the assembly would do now (folders found or made, files
 * uploaded, updated, moved or retired, files a person had already put
 * there), without doing it. It reads Drive: 502 `drive_unavailable` when
 * Google fails.
 */
export default defineEventHandler(
  async (event): Promise<AssemblyDrivePreviewDto> => {
    const { actor, assembly } = await resolveAssemblyRoute(event);
    requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
    return previewAssemblyDrive(assembly.id);
  },
);
