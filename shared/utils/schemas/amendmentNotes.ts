import { z } from "zod/v4";
import type { BodyMatches, SchemaChecks } from "./checks";
import type {
  AmendmentNoteCreateBody,
  AmendmentNoteUpdateBody,
} from "../../types/api";
import { AMENDMENT_NOTE_MAX_LENGTH } from "../amendmentNotes";
import { updatedAtSchema } from "./primitives";

const body = z
  .string()
  .max(AMENDMENT_NOTE_MAX_LENGTH)
  .refine((value) => value.trim().length > 0);

/** POST .../amendments/[amendment]/notes (AmendmentNoteCreateBody). */
export const amendmentNoteCreateBodySchema = z.strictObject({ body });

/** PUT .../amendments/[amendment]/notes/[note] (AmendmentNoteUpdateBody). */
export const amendmentNoteUpdateBodySchema = z.strictObject({
  body,
  updatedAt: updatedAtSchema,
});

// Compile-time checks (./checks.ts): each parsed body is assignable to its
// API type and keeps every key of it.
export type _AmendmentNoteSchemaChecks = SchemaChecks<
  [
    BodyMatches<
      AmendmentNoteCreateBody,
      z.output<typeof amendmentNoteCreateBodySchema>
    >,
    BodyMatches<
      AmendmentNoteUpdateBody,
      z.output<typeof amendmentNoteUpdateBodySchema>
    >,
  ]
>;
