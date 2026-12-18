import { z } from "zod/v4";
import type { BodyMatches, SchemaChecks } from "./checks";
import type {
  AgreementRecordTextBody,
  AgreementsRecordCreateBody,
} from "../../types/api";
import {
  RECORD_KEY_PATTERN,
  RECORD_TEXT_MAX_LENGTH,
} from "../agreementsRecord";
import { normalizeText } from "./content";
import { entityIdSchema, updatedAtSchema } from "./primitives";

/** POST .../agreements-record (AgreementsRecordCreateBody). */
export const agreementsRecordCreateBodySchema = z.strictObject({
  agendaItemId: entityIdSchema,
});

/** PUT .../agreements-record/texts (AgreementRecordTextBody). */
export const agreementRecordTextBodySchema = z.strictObject({
  key: z.string().regex(RECORD_KEY_PATTERN),
  // One line of the record: line ends become spaces.
  text: z
    .string()
    .max(RECORD_TEXT_MAX_LENGTH)
    .transform((value) => normalizeText(value).replace(/\s*\n\s*/g, " "))
    .nullable(),
  omitted: z.boolean(),
  updatedAt: updatedAtSchema.nullable(),
});

/**
 * DELETE .../signing/signed, of the acta de acuerdos and of any signed
 * document: `updatedAt` of the signing the page read, for the lock (FIR-4);
 * required.
 */
export const signedRemoveQuerySchema = z.object({
  updatedAt: updatedAtSchema,
});

// Compile-time checks (./checks.ts): each parsed body is assignable to its
// API type and keeps every key of it.
export type _AgreementsRecordBodiesMatch = SchemaChecks<
  [
    BodyMatches<
      AgreementsRecordCreateBody,
      z.output<typeof agreementsRecordCreateBodySchema>
    >,
    BodyMatches<
      AgreementRecordTextBody,
      z.output<typeof agreementRecordTextBodySchema>
    >,
  ]
>;
