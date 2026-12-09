/**
 * The platform's languages, the same six as CREUP's public website
 * (user's decision of 2026-12-02). Single source of truth: nuxt.config's
 * `i18n.locales`, the language menu, the Intl locales of dates
 * (shared/utils/dates.ts), the export languages, the accounts' language
 * (emails) and the i18n check scripts all derive from this list. Spanish is
 * the default and the fallback of every other language.
 *
 * Valencian has no two-letter ISO code: `val` keeps a clean `/val/` prefix,
 * and `language` carries its BCP 47 tag, which Intl reads as Catalan with
 * Valencian forms where it has them.
 */
export const LOCALE_DEFINITIONS = [
  {
    code: "es",
    language: "es-ES",
    file: "es.json",
    name: "Español",
    icon: "i-local-flag-es",
  },
  {
    code: "en",
    language: "en-GB",
    file: "en.json",
    name: "English",
    icon: "i-local-flag-gb",
  },
  {
    code: "ca",
    language: "ca-ES",
    file: "ca.json",
    name: "Català",
    icon: "i-local-flag-ct",
  },
  {
    code: "eu",
    language: "eu-ES",
    file: "eu.json",
    name: "Euskara",
    icon: "i-local-flag-pv",
  },
  {
    code: "gl",
    language: "gl-ES",
    file: "gl.json",
    name: "Galego",
    icon: "i-local-flag-ga",
  },
  {
    code: "val",
    language: "ca-ES-valencia",
    file: "val.json",
    name: "Valencià",
    icon: "i-local-flag-val",
  },
] as const;

export type LocaleCode = (typeof LOCALE_DEFINITIONS)[number]["code"];

export const DEFAULT_LOCALE: LocaleCode = "es";

/**
 * The cookie @nuxtjs/i18n keeps the browser's language in (nuxt.config's
 * detectBrowserLanguage).
 */
export const LOCALE_COOKIE_KEY = "user-locale";

export const LOCALE_CODES = LOCALE_DEFINITIONS.map(
  (entry) => entry.code,
) as unknown as readonly [LocaleCode, ...LocaleCode[]];

export function isLocaleCode(value: unknown): value is LocaleCode {
  return (
    typeof value === "string" &&
    (LOCALE_CODES as readonly string[]).includes(value)
  );
}

/** A supported locale code, else Spanish. */
export function toLocaleCode(value: unknown): LocaleCode {
  return isLocaleCode(value) ? value : DEFAULT_LOCALE;
}
