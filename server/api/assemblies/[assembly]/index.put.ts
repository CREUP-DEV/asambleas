import { readBodyWith } from "../../../utils/core/http";
import { defineEventHandler } from "h3";
import type { AssemblyDto } from "~~/shared/types/api";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { assemblyUpdateBodySchema } from "~~/shared/utils/schemas/assembly";
import { requireCan } from "../../../utils/domain/actor";
import { throwAssemblyMutationError } from "../../../utils/domain/assemblies";
import { updateAssembly } from "../../../utils/domain/assemblyWrites";
import { resolveAssemblyRoute } from "../../../utils/domain/assemblyRoute";
import { assertAssemblyWritable } from "../../../utils/domain/closedAssembly";

/** Edits the assembly (updateAssembly). Settings are merged over the stored ones. */
export default defineEventHandler(async (event): Promise<AssemblyDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  assertAssemblyWritable(actor, assembly);
  const body = await readBodyWith(event, assemblyUpdateBodySchema);

  try {
    return await updateAssembly(actor, assembly, body);
  } catch (error) {
    throwAssemblyMutationError("assemblies.update", error, event);
  }
});
