/**
 * The page's language for Nuxt UI and for `<html lang>`, shared by app.vue
 * and error.vue (Nuxt renders the error page instead of app.vue, so it sets
 * both itself). Pure, so it is unit-tested on its own (-uiLocale.test.ts).
 *
 * The leading dash keeps Nuxt from auto-importing this file
 * (`ignorePrefix`); import it explicitly.
 */
import { ca, en, es, eu, gl } from "@nuxt/ui/locale";
import { toLocaleCode, type LocaleCode } from "~~/shared/constants/locales";
import { ASSEMBLY_INTL_LOCALES } from "~~/shared/utils/dates";

// Nuxt UI has no Valencian: its Catalan texts serve it.
const UI_LOCALES: Readonly<Record<LocaleCode, typeof es>> = {
  es,
  en,
  ca,
  eu,
  gl,
  val: ca,
};

/** Nuxt UI's texts for the app's locale (Spanish for an unknown one). */
export function uiLocaleFor(locale: string): typeof es {
  return UI_LOCALES[toLocaleCode(locale)];
}

/**
 * A BCP 47 tag ("ca-ES-valencia"), never the app code ("val"): screen
 * readers and hyphenation read it. Spanish's for an unknown locale. The
 * one lookup of the interface's tag: ContentView's labels use it too
 * (uiLanguageTag), so they never disagree with `<html lang>`.
 */
export function htmlLangFor(locale: string): string {
  return ASSEMBLY_INTL_LOCALES[toLocaleCode(locale)];
}
