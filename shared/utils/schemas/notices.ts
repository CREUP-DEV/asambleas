import { z } from "zod/v4";
import type { BodyMatches, SchemaChecks } from "./checks";
import type { MeNoticesSeenBody } from "../../types/api";
import { isoInstantSchema } from "./primitives";

/** PUT /api/me/notices/seen (MeNoticesSeenBody). */
export const noticesSeenBodySchema = z.strictObject({
  at: isoInstantSchema,
});

// Compile-time checks (./checks.ts): each parsed body is assignable to its
// API type and keeps every key of it.
export type _NoticesSeenSchemaChecks = SchemaChecks<
  [BodyMatches<MeNoticesSeenBody, z.output<typeof noticesSeenBodySchema>>]
>;
