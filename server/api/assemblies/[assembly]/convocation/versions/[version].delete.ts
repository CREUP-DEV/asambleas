import { createError, defineEventHandler, getRouterParam } from "h3";
import type { ConvocationVersionDto } from "~~/shared/types/api";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { db } from "../../../../../db";
import { requireCan } from "../../../../../utils/domain/actor";
import { throwAssemblyMutationError } from "../../../../../utils/domain/assemblies";
import { resolveAssemblyRoute } from "../../../../../utils/domain/assemblyRoute";
import {
  deleteConvocationVersion,
  loadConvocationVersions,
} from "../../../../../utils/domain/convocation";
import { STORED_PDF_NAME } from "../../../../../utils/domain/documents";
import { assertAssemblyWritable } from "../../../../../utils/domain/closedAssembly";

/**
 * Deletes one signed convocatoria a later upload replaced (UXS-15), named
 * by its stored file name (the last part of `ConvocationVersionDto.url`):
 * its file goes and `convocation_version_deleted` is recorded. Only
 * `assembly:manage`, who lists them; the current one is taken away with
 * DELETE .../convocation. 404 for a name no listed version carries.
 * Returns the versions left, as GET .../convocation/versions.
 */
export default defineEventHandler(
  async (event): Promise<ConvocationVersionDto[]> => {
    const { actor, assembly } = await resolveAssemblyRoute(event);
    requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
    assertAssemblyWritable(actor, assembly);
    const name = getRouterParam(event, "version");
    if (!name || !STORED_PDF_NAME.test(name)) {
      throw createError({ statusCode: 400, message: "Archivo no válido" });
    }
    try {
      await deleteConvocationVersion(actor, assembly, name);
      return await loadConvocationVersions(db, assembly.id);
    } catch (error) {
      throwAssemblyMutationError(
        "assemblies.convocation.deleteVersion",
        error,
        event,
      );
    }
  },
);
