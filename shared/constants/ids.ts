/**
 * The shape of the ids the platform hands out (ARQ-31). Plain values, with
 * no import, so `shared/types` and client code read them without loading
 * zod; the schemas built from them live in `shared/utils/schemas/primitives.ts`.
 */

/**
 * An id of a domain row, unanchored, for patterns that embed one
 * (`item:<id>`, `logo-<id>-<version>.webp`).
 */
export const ENTITY_ID_SOURCE = "[a-z0-9]{20,32}";

/**
 * Ids of domain rows: what `cuid()` generates (24 characters) and the fixed
 * ids that are not cuid2, such as GENERIC_EXECUTIVE_MEMBER_ID (25).
 */
export const ENTITY_ID_PATTERN = new RegExp(`^${ENTITY_ID_SOURCE}$`);

/**
 * Account ids (`users.id`), unanchored: better-auth's default `generateId`,
 * 32 letters and digits.
 */
export const USER_ID_SOURCE = "[a-zA-Z0-9]{32}";

export const USER_ID_PATTERN = new RegExp(`^${USER_ID_SOURCE}$`);
