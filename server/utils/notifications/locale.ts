import {
  createAppTranslator,
  loadExportLabels,
  type Translate,
} from "../export/labels";
import {
  DEFAULT_LOCALE,
  LOCALE_DEFINITIONS,
  toLocaleCode,
  type LocaleCode,
} from "~~/shared/constants/locales";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import { formatAssemblyOrdinal } from "~~/shared/utils/assemblyName";

/**
 * The language of an email: the recipient account's (users.locale, set
 * from the language it uses the platform in), Spanish while it has none
 * (user's decision of 2026-12-02). Every fixed text of an email lives under
 * `email.*` in the locale files and is read here through the export
 * worker's translator, which falls back to Spanish for a key a language
 * still lacks. What users wrote (titles, codes, names, notes) is never
 * translated.
 */

export type EmailTranslate = Translate;

export function emailLocale(stored: string | null | undefined): LocaleCode {
  return toLocaleCode(stored);
}

/**
 * Loads the strings of an email in `locale`, and Spanish's, once per
 * process: await it before emailTranslator, which throws otherwise.
 */
export function loadEmailLabels(locale: LocaleCode): Promise<void> {
  return loadExportLabels(locale);
}

export function emailTranslator(locale: LocaleCode): EmailTranslate {
  return createAppTranslator(locale);
}

/** The BCP 47 tag of `<html lang>` (`ca-ES-valencia` for Valencian). */
export function emailHtmlLang(locale: LocaleCode): string {
  return (
    LOCALE_DEFINITIONS.find((entry) => entry.code === locale)?.language ??
    LOCALE_DEFINITIONS[0].language
  );
}

/**
 * The origin of the platform's pages in `locale`, as @nuxtjs/i18n's
 * `prefix_except_default` routes them: no prefix for Spanish, `/en`,
 * `/ca`... otherwise (the paths after it stay Spanish). Only for page
 * links: the fonts and the logo are served from the bare origin.
 */
export function localizedOrigin(origin: string, locale: LocaleCode): string {
  return locale === DEFAULT_LOCALE ? origin : `${origin}/${locale}`;
}

/**
 * "80.ª AGO", "80th AGO", "80a AGO": the assembly as the email's badge and
 * subject tag, as the reader sees it on screen in that language.
 */
export function emailAssemblyTag(
  assembly: { number: number; type: string },
  locale: LocaleCode,
): string {
  return formatAssemblyOrdinal(assembly, locale);
}

const ROLE_KEYS: ReadonlyMap<string, string> = new Map(
  Object.entries(SYSTEM_ROLES).map(([key, name]) => [
    name,
    `shell.roles.${key.toLowerCase()}`,
  ]),
);

/**
 * A platform role's name as the UI shows it (`shell.roles.*`, as
 * ShellRoleBadge does); a custom role keeps its stored name.
 */
export function emailRoleName(name: string, t: EmailTranslate): string {
  const key = ROLE_KEYS.get(name);
  if (!key) return name;
  const label = t(key);
  return label === key ? name : label;
}
