import { defineEventHandler } from "h3";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import type { AssemblyDriveDto } from "~~/shared/types/api";
import { requireCan } from "../../../../utils/domain/actor";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";
import { loadAssemblyDrive } from "../../../../utils/drive/service";

/**
 * The copy of the assembly's documentation in Google Drive: whether this
 * server has it configured, the folder it is bound to and how the last
 * sync went. For whoever manages assemblies.
 */
export default defineEventHandler(async (event): Promise<AssemblyDriveDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  return loadAssemblyDrive(assembly.id);
});
