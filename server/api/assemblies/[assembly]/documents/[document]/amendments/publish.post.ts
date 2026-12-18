import { readBodyWith } from "../../../../../../utils/core/http";
import { defineEventHandler } from "h3";
import type { DocumentAmendmentsDto } from "~~/shared/types/api";
import { publishAmendmentsBodySchema } from "~~/shared/utils/schemas/amendment";
import {
  loadAmendmentDocumentContext,
  publishAmendments,
} from "../../../../../../utils/domain/amendments";
import { assertAssemblyWritable } from "../../../../../../utils/domain/closedAssembly";

/** The Secretaría makes validated amendments visible to everyone. */
export default defineEventHandler(
  async (event): Promise<DocumentAmendmentsDto> => {
    const ctx = await loadAmendmentDocumentContext(event);
    assertAssemblyWritable(ctx.actor, ctx.assembly);
    const body = await readBodyWith(event, publishAmendmentsBodySchema, {
      empty: {},
    });
    return publishAmendments(ctx, body);
  },
);
