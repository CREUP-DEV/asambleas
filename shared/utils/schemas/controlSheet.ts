import { z } from "zod/v4";
import type { BodyMatches, SchemaChecks } from "./checks";
import { CONTROL_SHEET_OBSERVATIONS_MAX_LENGTH } from "../../constants/controlSheet";
import { CONTROL_SHEET_MANUAL_RESULTS } from "../../constants/domain";
import type {
  ControlSheetAmendmentBody,
  ControlSheetItemBody,
} from "../../types/api";
import { entityIdSchema, updatedAtSchema } from "./primitives";

/**
 * A field's lock token: the `updatedAt` the client read, null while the
 * field was never written (`sameToken` in server/utils/domain/controlSheet.ts).
 */
const token = updatedAtSchema.nullable();

const field = <T extends z.ZodType>(value: T) =>
  z.strictObject({ value, updatedAt: token });

/** Observations as saved: line ends kept, outer blank space dropped. */
const observations = z
  .string()
  .max(CONTROL_SHEET_OBSERVATIONS_MAX_LENGTH)
  .transform((value) => value.replace(/\r\n?/g, "\n").trim());

const atLeastOne = (value: Record<string, unknown>) =>
  Object.values(value).some((entry) => entry !== undefined);

/** PATCH .../control-sheet/items/[item] (ControlSheetItemBody). */
export const controlSheetItemBodySchema = z
  .strictObject({
    observations: field(observations).optional(),
    result: field(z.enum(CONTROL_SHEET_MANUAL_RESULTS).nullable()).optional(),
    treated: field(z.boolean()).optional(),
  })
  .refine(atLeastOne, { message: "Nada que cambiar" });

/** PATCH .../control-sheet/amendments/[amendment] (ControlSheetAmendmentBody). */
export const controlSheetAmendmentBodySchema = z
  .strictObject({
    observations: field(observations).optional(),
    observationsAppend: observations
      .refine((value) => value.length > 0)
      .optional(),
    treated: field(z.boolean()).optional(),
  })
  .refine(atLeastOne, { message: "Nada que cambiar" })
  .refine(
    (value) =>
      value.observations === undefined ||
      value.observationsAppend === undefined,
    { message: "O se reemplazan las observaciones o se añade a ellas" },
  );

/**
 * The observations once `addition` is added after them, a blank line
 * apart (ControlSheetAmendmentBody.observationsAppend).
 */
export function appendObservations(current: string, addition: string): string {
  return current.trim() === "" ? addition : `${current}\n\n${addition}`;
}

/** GET .../control-sheet/history: one row of the sheet. */
export const controlSheetHistoryQuerySchema = z.strictObject({
  row: entityIdSchema,
});

// Compile-time checks (./checks.ts): each parsed body is assignable to its
// API type and keeps every key of it.
export type _ControlSheetSchemaChecks = SchemaChecks<
  [
    BodyMatches<
      ControlSheetItemBody,
      z.output<typeof controlSheetItemBodySchema>
    >,
    BodyMatches<
      ControlSheetAmendmentBody,
      z.output<typeof controlSheetAmendmentBodySchema>
    >,
  ]
>;
