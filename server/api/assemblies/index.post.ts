import { readBodyWith } from "../../utils/core/http";
import { defineEventHandler, setResponseStatus } from "h3";
import type { AssemblyDto } from "~~/shared/types/api";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { assemblyCreateBodySchema } from "~~/shared/utils/schemas/assembly";
import { requireActor, requireCan } from "../../utils/domain/actor";
import { throwAssemblyMutationError } from "../../utils/domain/assemblies";
import { createAssembly } from "../../utils/domain/assemblyWrites";

/**
 * Creates a draft assembly and, unless told not to, its default calendar
 * from the calendar rules of its type (createAssembly).
 */
export default defineEventHandler(async (event): Promise<AssemblyDto> => {
  const actor = await requireActor(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_CREATE);
  const body = await readBodyWith(event, assemblyCreateBodySchema);

  try {
    const assembly = await createAssembly(actor, body);
    setResponseStatus(event, 201);
    return assembly;
  } catch (error) {
    throwAssemblyMutationError("assemblies.create", error, event);
  }
});
