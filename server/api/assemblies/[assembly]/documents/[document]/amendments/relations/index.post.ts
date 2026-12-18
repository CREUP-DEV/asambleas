import { readBodyWith } from "../../../../../../../utils/core/http";
import { defineEventHandler, setResponseStatus } from "h3";
import type { RelationDto } from "~~/shared/types/api";
import { relationBodySchema } from "~~/shared/utils/schemas/amendment";
import {
  createAmendmentRelation,
  loadAmendmentDocumentContext,
} from "../../../../../../../utils/domain/amendments";
import { assertAssemblyWritable } from "../../../../../../../utils/domain/closedAssembly";

/** Links two amendments of the document (incompatible, duplicate...). */
export default defineEventHandler(async (event): Promise<RelationDto> => {
  const ctx = await loadAmendmentDocumentContext(event);
  assertAssemblyWritable(ctx.actor, ctx.assembly);
  const body = await readBodyWith(event, relationBodySchema, { empty: {} });
  const relation = await createAmendmentRelation(ctx, body);
  setResponseStatus(event, 201);
  return relation;
});
