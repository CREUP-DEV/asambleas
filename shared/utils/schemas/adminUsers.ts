import { z } from "zod/v4";
import type { BodyMatches, SchemaChecks } from "./checks";
import {
  ADMIN_USERS_ACCESS_FILTERS,
  ADMIN_USERS_CURSOR_MAX_LENGTH,
  ADMIN_USERS_MAX_LIMIT,
  ADMIN_USERS_PAGE_DEFAULT_LIMIT,
  ADMIN_USERS_ROLE_MAX_LENGTH,
  ADMIN_USERS_SEARCH_MAX_LENGTH,
} from "../../constants/domain";
import { USER_ID_PATTERN } from "../../constants/ids";
import type { AdminUsersCursor, AdminUsersQuery } from "../../types/api";

/**
 * The query of GET /api/admin/users (docs/api.md, "Users list"): a page by
 * name, keyset on (name, id) as the activity lists page on (time, id).
 */

function toBase64Url(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fromBase64Url(value: string): string {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/**
 * The opaque `nextCursor` of a users page: the last row's name and id, as
 * UTF-8 (a name may carry any character).
 */
export function encodeAdminUsersCursor(cursor: AdminUsersCursor): string {
  return toBase64Url(JSON.stringify([cursor.name, cursor.id]));
}

/** The position in a cursor, or null when it is not one this API issued. */
export function decodeAdminUsersCursor(value: string): AdminUsersCursor | null {
  if (
    value.length > ADMIN_USERS_CURSOR_MAX_LENGTH ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  ) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(fromBase64Url(value));
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      // PostgreSQL rejects NUL in text: a 400, never a 500.
      !parsed[0].includes("\u0000") &&
      typeof parsed[1] === "string" &&
      USER_ID_PATTERN.test(parsed[1])
    ) {
      return { name: parsed[0], id: parsed[1] };
    }
  } catch {
    // Not base64, not UTF-8 or not JSON: not a cursor.
  }
  return null;
}

/** `cursor` query parameter: decoded, or a validation error. */
const adminUsersCursorSchema = z
  .string()
  .transform((value, ctx): AdminUsersCursor => {
    const cursor = decodeAdminUsersCursor(value);
    if (!cursor) {
      ctx.addIssue({ code: "custom", message: "Cursor inválido" });
      return z.NEVER;
    }
    return cursor;
  });

/** Trimmed; blank is undefined. */
const trimmedParam = (max: number) =>
  z
    .string()
    .max(max)
    .optional()
    .transform((value) => value?.trim() || undefined);

/** GET /api/admin/users. */
export const adminUsersQuerySchema = z.object({
  cursor: adminUsersCursorSchema.optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(ADMIN_USERS_MAX_LIMIT)
    .default(ADMIN_USERS_PAGE_DEFAULT_LIMIT),
  access: z.enum(ADMIN_USERS_ACCESS_FILTERS).default("all"),
  q: trimmedParam(ADMIN_USERS_SEARCH_MAX_LENGTH),
  role: trimmedParam(ADMIN_USERS_ROLE_MAX_LENGTH),
});

// Compile-time checks (./checks.ts): each parsed body is assignable to its
// API type and keeps every key of it.
export type _AdminUsersSchemaChecks = SchemaChecks<
  [BodyMatches<AdminUsersQuery, z.output<typeof adminUsersQuerySchema>>]
>;
