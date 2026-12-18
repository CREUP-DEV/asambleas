import { z } from "zod/v4";
import type { BodyMatches, SchemaChecks } from "./checks";
import {
  HEADCOUNT_NOTE_MAX_LENGTH,
  HEADCOUNT_MAX_ENTRIES,
  HEADCOUNTS_FOR_LIVE,
} from "../../constants/headcount";
import type { HeadcountBody, HeadcountUpdateBody } from "../../types/api";
import { ATTENDANCE_MARKS } from "../../constants/domain";
import { normalizeText } from "./content";
import { entityIdSchema, updatedAtSchema, userIdSchema } from "./primitives";

/**
 * Request bodies of the headcounts API (docs/api.md, "Headcounts"). Each
 * schema is checked against its type in shared/types/api.ts below.
 */

const noteSchema = z
  .string()
  .max(HEADCOUNT_NOTE_MAX_LENGTH)
  .transform((value) => {
    const text = normalizeText(value).replace(/\s+/g, " ").trim();
    return text === "" ? null : text;
  })
  .nullable()
  .optional();

const entrySchema = z.strictObject({
  memberId: entityIdSchema,
  mark: z.enum(ATTENDANCE_MARKS),
  delegateId: entityIdSchema.nullable().optional(),
});

/** What a new count and a correction both carry. */
const headcountFieldsSchema = z.strictObject({
  entries: z.array(entrySchema).max(HEADCOUNT_MAX_ENTRIES),
  guests: z.array(userIdSchema).max(HEADCOUNT_MAX_ENTRIES).optional(),
  note: noteSchema,
});

/**
 * POST /api/assemblies/[assembly]/headcounts (HeadcountBody). Only a new
 * count carries `expectedLatestId` (CON-8); a correction refuses it.
 */
export const headcountBodySchema = headcountFieldsSchema.extend({
  expectedLatestId: entityIdSchema.nullable().optional(),
});

/**
 * GET /api/assemblies/[assembly]/headcounts: `?for=live` asks for what the
 * live view reads (HEADCOUNTS_FOR_LIVE). Not strict: the room view's `view`
 * goes through too (resolveAssemblyRoute reads it).
 */
export const headcountsQuerySchema = z.object({
  for: z.literal(HEADCOUNTS_FOR_LIVE).optional(),
});

/** PUT /api/assemblies/[assembly]/headcounts/[headcount]. */
export const headcountUpdateBodySchema = headcountFieldsSchema.extend({
  updatedAt: updatedAtSchema,
});

// Compile-time checks (./checks.ts): each parsed body is assignable to its
// API type and keeps every key of it.
export type _HeadcountSchemaChecks = SchemaChecks<
  [
    BodyMatches<HeadcountBody, z.output<typeof headcountBodySchema>>,
    BodyMatches<
      HeadcountUpdateBody,
      z.output<typeof headcountUpdateBodySchema>
    >,
  ]
>;
