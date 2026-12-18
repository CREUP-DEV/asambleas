import { z } from "zod/v4";
import type { BodyMatches, SchemaChecks } from "./checks";
import type {
  DocumentNoteCreateBody,
  DocumentNoteUpdateBody,
} from "../../types/api";
import {
  DOCUMENT_NOTE_MAX_LENGTH,
  DOCUMENT_NOTE_QUOTE_MAX_LENGTH,
} from "../documentNotes";
import { updatedAtSchema } from "./primitives";

/** Longest block text a stretch can point into. */
const MAX_OFFSET = 1_000_000;

const body = z
  .string()
  .max(DOCUMENT_NOTE_MAX_LENGTH)
  .refine((value) => value.trim().length > 0);

const anchor = z
  .strictObject({
    blockId: z.string().regex(/^[\w-]{1,64}$/),
    from: z.number().int().min(0).max(MAX_OFFSET),
    to: z.number().int().min(1).max(MAX_OFFSET),
    quote: z.string().min(1).max(DOCUMENT_NOTE_QUOTE_MAX_LENGTH),
  })
  .refine((value) => value.to > value.from);

/** POST .../documents/[document]/notes (DocumentNoteCreateBody). */
export const documentNoteCreateBodySchema = z.strictObject({
  anchor: anchor.nullable().optional(),
  body,
});

/** PUT .../documents/[document]/notes/[note] (DocumentNoteUpdateBody). */
export const documentNoteUpdateBodySchema = z.strictObject({
  body,
  updatedAt: updatedAtSchema,
});

// Compile-time checks (./checks.ts): each parsed body is assignable to its
// API type and keeps every key of it.
export type _DocumentNoteSchemaChecks = SchemaChecks<
  [
    BodyMatches<
      DocumentNoteCreateBody,
      z.output<typeof documentNoteCreateBodySchema>
    >,
    BodyMatches<
      DocumentNoteUpdateBody,
      z.output<typeof documentNoteUpdateBodySchema>
    >,
  ]
>;
