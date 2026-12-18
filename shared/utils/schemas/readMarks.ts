import { z } from "zod/v4";
import type { BodyMatches, SchemaChecks } from "./checks";
import { READ_MARKS_MAX_IDS } from "../../constants/readMarks";
import type { ReadMarksBody } from "../../types/api";
import { entityIdSchema } from "./primitives";

const ids = z.array(entityIdSchema).max(READ_MARKS_MAX_IDS).optional();

/** PUT /api/assemblies/[assembly]/read-marks (ReadMarksBody). */
export const readMarksBodySchema = z
  .strictObject({
    read: z.boolean(),
    documentIds: ids,
    amendmentIds: ids,
  })
  .refine(
    (body) =>
      (body.documentIds?.length ?? 0) + (body.amendmentIds?.length ?? 0) > 0,
  );

// Compile-time checks (./checks.ts): each parsed body is assignable to its
// API type and keeps every key of it.
export type _ReadMarksSchemaChecks = SchemaChecks<
  [BodyMatches<ReadMarksBody, z.output<typeof readMarksBodySchema>>]
>;
