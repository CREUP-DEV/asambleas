import { defineEventHandler } from "h3";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { requireCan } from "../../../utils/domain/actor";
import { deleteAssembly } from "../../../utils/domain/assemblyWrites";
import { resolveAssemblyRoute } from "../../../utils/domain/assemblyRoute";

/**
 * Deletes a draft assembly with everything it holds (deleteAssembly: 409
 * unless a draft, 409 `drive_copy_pending` while its copy in Drive has not
 * retired its documents).
 */
export default defineEventHandler(async (event): Promise<{ success: true }> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  return deleteAssembly(event, actor, assembly);
});
