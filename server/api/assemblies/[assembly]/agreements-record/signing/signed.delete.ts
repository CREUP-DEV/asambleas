import { defineEventHandler } from "h3";
import type { AgreementsRecordDto } from "~~/shared/types/api";
import { signedRemoveQuerySchema } from "~~/shared/utils/schemas/agreementsRecord";
import { readQueryWith } from "../../../../../utils/core/http";
import { requireRecordManager } from "../../../../../utils/domain/agreementsRecord";
import { removeSignedRecord } from "../../../../../utils/domain/agreementsSigning";
import { throwMutationError } from "../../../../../utils/errors";
import { resolveAssemblyRoute } from "../../../../../utils/domain/assemblyRoute";

/**
 * Withdraws the signed acta de acuerdos: the generated PDF stands again.
 * `?updatedAt=` is the signing the page read: 409 `stale_write` when it
 * was signed or prepared since. A page of the previous release sends none,
 * and for one release still removes unchecked.
 */
export default defineEventHandler(
  async (event): Promise<AgreementsRecordDto> => {
    const { actor, assembly } = await resolveAssemblyRoute(event);
    requireRecordManager(actor);
    const { updatedAt } = readQueryWith(event, signedRemoveQuerySchema);
    try {
      return await removeSignedRecord(actor, assembly, updatedAt);
    } catch (error) {
      throwMutationError("agreementsRecord.unsign", error, event);
    }
  },
);
