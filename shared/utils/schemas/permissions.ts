import { z } from "zod/v4";
import type { BodyMatches, SchemaChecks } from "./checks";
import {
  ALL_PERMISSION_KEYS,
  type PermissionKey,
} from "../../constants/permissions";
import type { PermissionsBody } from "../../types/api";

/**
 * PUT /api/admin/users/[id]/permissions (the permissions granted to one user
 * on top of their role) and PUT /api/admin/roles/[id]/permissions (what a
 * role grants), as the full set (an empty list removes every key). The shape
 * is checked here (400 when malformed); keys outside the catalog are
 * reported by `unknownPermissionKeys` and refused with 422, never ignored.
 */
export const permissionsBodySchema = z.object({
  permissions: z
    .array(z.string().trim().min(1).max(100))
    .max(ALL_PERMISSION_KEYS.length * 2),
});

/** Keys of `keys` that are not permission keys, without duplicates. */
export function unknownPermissionKeys(keys: readonly string[]): string[] {
  const known = new Set<string>(ALL_PERMISSION_KEYS);
  return [...new Set(keys.filter((key) => !known.has(key)))];
}

/** The requested keys in catalog order, without duplicates. */
export function normalizePermissionKeys(
  keys: readonly string[],
): PermissionKey[] {
  const requested = new Set(keys);
  return ALL_PERMISSION_KEYS.filter((key) => requested.has(key));
}

// Compile-time checks (./checks.ts): each parsed body is assignable to its
// API type and keeps every key of it.
export type _PermissionsSchemaChecks = SchemaChecks<
  [BodyMatches<PermissionsBody, z.output<typeof permissionsBodySchema>>]
>;
