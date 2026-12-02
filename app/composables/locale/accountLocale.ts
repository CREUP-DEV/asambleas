import type { MeDto } from "~~/shared/types/api";
import type { LocaleCode } from "~~/shared/constants/locales";

/**
 * The account's language on the server (users.locale, PUT /api/me/locale),
 * which its emails follow. The request itself is made by
 * app/plugins/account-locale.client.ts, which registers it here: the
 * language menu calls `rememberAccountLocale` from a menu callback, outside
 * any component's setup, where useApi() could not be created.
 */

export type AccountLocaleSender = (
  locale: LocaleCode,
  options: { onlyIfUnset: boolean },
) => void;

let sender: AccountLocaleSender | null = null;

export function registerAccountLocaleSender(
  next: AccountLocaleSender | null,
): void {
  sender = next;
}

/**
 * Stores `locale` as the account's language, after a switch in the language
 * menu. Fire and forget: nothing on the server, signed out or while an
 * Admin acts as another account (the plugin checks), and a failure says
 * nothing, since only the emails' language depends on it.
 */
export function rememberAccountLocale(locale: LocaleCode): void {
  sender?.(locale, { onlyIfUnset: false });
}

/** Per browser and account: its first language was already sent. */
export function accountLocaleStorageKey(userId: string): string {
  return `creup:account-locale-sent:${userId}`;
}

/**
 * Whether the page may write the account's language: signed in, and as
 * itself (an Admin acting as an account never changes that person's).
 */
export function canStoreAccountLocale(
  me: Pick<MeDto, "id" | "impersonation"> | null | undefined,
): me is Pick<MeDto, "id" | "impersonation"> {
  return Boolean(me) && !me!.impersonation;
}
