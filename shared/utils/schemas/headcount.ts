import { z } from "zod/v4";
import {
  HEADCOUNT_NOTE_MAX_LENGTH,
  HEADCOUNT_MAX_ENTRIES,
} from "../../constants/headcount";
import type { HeadcountBody, HeadcountUpdateBody } from "../../types/api";
import { ATTENDANCE_MARKS } from "../headcount";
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

/** PUT /api/assemblies/[assembly]/headcounts/[headcount]. */
export const headcountUpdateBodySchema = headcountFieldsSchema.extend({
  updatedAt: updatedAtSchema,
});

// Compile-time checks: every parsed body is assignable to its API type.
type Assignable<T, U extends T> = U;
export type _HeadcountSchemaChecks = [
  Assignable<HeadcountBody, z.output<typeof headcountBodySchema>>,
  Assignable<HeadcountUpdateBody, z.output<typeof headcountUpdateBodySchema>>,
];
