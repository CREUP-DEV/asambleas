import { and, eq, isNull } from "drizzle-orm";
import { db } from "../../db";
import { users } from "../../db/schema";
import type { Actor } from "../domain/actor";
import { keepUpdatedAt } from "../optimisticLock";
import type { LocaleCode } from "~~/shared/constants/locales";

/**
 * Stores the language the account uses (users.locale), which its emails
 * follow (server/utils/notifications). Nothing is written while an Admin
 * acts as the account: the language is the person's, and what the Admin
 * picks to read the platform in says nothing about it. With `onlyIfUnset`,
 * only an account with no language yet gets one. It keeps `updatedAt`, the
 * lock of the admin users form, which a language change must not make
 * stale. Returns whether it wrote.
 */
export async function storeAccountLocale(
  actor: Actor,
  locale: LocaleCode,
  options: { onlyIfUnset?: boolean } = {},
): Promise<boolean> {
  if (actor.impersonation) return false;
  const rows = await db
    .update(users)
    .set({ locale, updatedAt: keepUpdatedAt(users.updatedAt) })
    .where(
      options.onlyIfUnset
        ? and(eq(users.id, actor.user.id), isNull(users.locale))
        : eq(users.id, actor.user.id),
    )
    .returning({ id: users.id });
  return rows.length > 0;
}
