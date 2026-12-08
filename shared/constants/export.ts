import { LOCALE_CODES, type LocaleCode } from "./locales";

/**
 * What an export may be asked for (`shared/utils/schemas/export.ts`), apart
 * from its schemas so the client reads it without loading zod.
 */

/** Locales an export can be rendered in: every app locale. */
export const EXPORT_LOCALES = LOCALE_CODES;
export type ExportLocale = LocaleCode;

/**
 * - `clean`: the consolidated text if stored, else the published base, else
 *   the working draft (editors only).
 * - `annotated`: the base with every approved amendment marked in place,
 *   followed by an annex of all amendments and their outcomes.
 */
export const EXPORT_VARIANTS = ["clean", "annotated"] as const;
export type ExportVariant = (typeof EXPORT_VARIANTS)[number];
