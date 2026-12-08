import { z } from "zod/v4";
import { ENTITY_ID_PATTERN, USER_ID_PATTERN } from "../../constants/ids";

/**
 * The one definition of each primitive the API validates (ARQ-31): ids of
 * domain rows, account ids and ISO instants. Schemas, resolvers and route
 * checks import them from here, never a copy of their own. The patterns
 * themselves live in `shared/constants/ids.ts`, which `shared/types` and
 * client code import: this module loads zod.
 */

export const entityIdSchema = z.string().regex(ENTITY_ID_PATTERN);

/** Whether a route param or a value is shaped like a domain row's id. */
export function isEntityId(value: string | null | undefined): value is string {
  return typeof value === "string" && ENTITY_ID_PATTERN.test(value);
}

export const userIdSchema = z.string().regex(USER_ID_PATTERN);

/**
 * An ISO 8601 date-time with its offset that Postgres can cast
 * (`::timestamptz`): the format alone lets year 0000 through, which
 * Postgres refuses.
 */
export const isoInstantSchema = z.iso
  .datetime({ offset: true })
  .refine((value) => Number(value.slice(0, 4)) >= 1, {
    message: "Fecha fuera de rango",
  });

/** The `updatedAt` a client echoes back for optimistic locking. */
export const updatedAtSchema = isoInstantSchema;
