import { readBodyWith } from "../../../utils/core/http";
import { defineEventHandler } from "h3";
import type { AssemblyDto } from "~~/shared/types/api";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { calendarBodySchema } from "~~/shared/utils/schemas/assembly";
import { requireCan } from "../../../utils/domain/actor";
import { throwAssemblyMutationError } from "../../../utils/domain/assemblies";
import { updateCalendar } from "../../../utils/domain/assemblyWrites";
import { resolveAssemblyRoute } from "../../../utils/domain/assemblyRoute";
import { assertAssemblyWritable } from "../../../utils/domain/closedAssembly";

/**
 * Upserts the listed milestones (updateCalendar; a null date deletes one).
 * Milestones that are not listed stay as they are.
 */
export default defineEventHandler(async (event): Promise<AssemblyDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  assertAssemblyWritable(actor, assembly);
  const body = await readBodyWith(event, calendarBodySchema);

  try {
    return await updateCalendar(actor, assembly, body);
  } catch (error) {
    throwAssemblyMutationError("assemblies.calendar", error, event);
  }
});
