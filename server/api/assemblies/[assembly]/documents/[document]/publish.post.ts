import { readBodyWith } from "../../../../../utils/core/http";
import { defineEventHandler } from "h3";
import {
  publishDocument,
  resolveDocumentRoute,
} from "../../../../../utils/domain/documents";
import type { DocumentDto } from "~~/shared/types/api";
import { documentActionSchema } from "~~/shared/utils/schemas/document";
import { assertAssemblyWritable } from "../../../../../utils/domain/closedAssembly";

export default defineEventHandler(async (event): Promise<DocumentDto> => {
  const ctx = await resolveDocumentRoute(event);
  assertAssemblyWritable(ctx.actor, ctx.assembly);
  const body = await readBodyWith(event, documentActionSchema);
  return publishDocument(ctx, body);
});
