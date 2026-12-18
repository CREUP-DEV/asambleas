import { createHash } from "node:crypto";
import type { FormatChange } from "../../../shared/types/content";
import {
  EXPORT_LOCALES,
  type ExportLocale,
} from "../../../shared/constants/export";
import {
  ASSEMBLY_INTL_LOCALES,
  assemblyDateFormatter,
  formatLongDate,
} from "../../../shared/utils/dates";

/**
 * Server-side labels for PDF exports and emails. The worker has no request
 * and no vue-i18n instance, so it reads the locale files directly. Only
 * `{name}` placeholders are supported.
 *
 * A language's file loads with the first email or export that needs it
 * (loadExportLabels, IDI-1), not at boot: each is some 430 KB of interface
 * strings, and this module is reached from boot plugins (notifications,
 * Drive, packages). The translators stay synchronous, so whatever builds an
 * email or a PDF awaits loadExportLabels(locale) first; a translator made
 * before that throws ExportLabelsNotLoadedError instead of printing keys.
 */

export { EXPORT_LOCALES, type ExportLocale };

/** The Intl locale of each export locale (the platform's own table). */
export const EXPORT_INTL_LOCALES: Readonly<Record<ExportLocale, string>> =
  ASSEMBLY_INTL_LOCALES;

type Messages = Record<string, unknown>;

/** The fallback of every language, loaded with each of them. */
const FALLBACK: ExportLocale = "es";

/**
 * Each language's file as a chunk of its own, imported on demand. Once
 * imported a chunk stays for the life of the process, so a language costs
 * memory only from its first email or export on.
 */
const LOADERS: Record<ExportLocale, () => Promise<{ default: unknown }>> = {
  es: () => import("../../../i18n/locales/es.json"),
  en: () => import("../../../i18n/locales/en.json"),
  ca: () => import("../../../i18n/locales/ca.json"),
  eu: () => import("../../../i18n/locales/eu.json"),
  gl: () => import("../../../i18n/locales/gl.json"),
  val: () => import("../../../i18n/locales/val.json"),
};

const loaded = new Map<ExportLocale, Messages>();
const loading = new Map<ExportLocale, Promise<void>>();

function isExportLocale(locale: string): locale is ExportLocale {
  return Object.hasOwn(LOADERS, locale);
}

function loadOne(locale: ExportLocale): Promise<void> {
  if (loaded.has(locale)) return Promise.resolve();
  let pending = loading.get(locale);
  if (!pending) {
    pending = LOADERS[locale]().then((module) => {
      loaded.set(locale, module.default as Messages);
    });
    // A failed import is tried again by the next caller.
    pending.catch(() => loading.delete(locale));
    loading.set(locale, pending);
  }
  return pending;
}

/**
 * Loads the strings of `locale` and of Spanish, its fallback, once per
 * process. Await it before making a translator, a format labeller or a
 * labels fingerprint for that language.
 */
export async function loadExportLabels(locale: ExportLocale): Promise<void> {
  await Promise.all([
    loadOne(FALLBACK),
    isExportLocale(locale) ? loadOne(locale) : undefined,
  ]);
}

/** Whether loadExportLabels(locale) has finished (for tests). */
export function exportLabelsLoaded(locale: ExportLocale): boolean {
  return (
    loaded.has(FALLBACK) && (!isExportLocale(locale) || loaded.has(locale))
  );
}

/** A translator made before its language's strings were loaded. */
export class ExportLabelsNotLoadedError extends Error {
  constructor(locale: string) {
    super(
      `The labels of "${locale}" are not loaded: await loadExportLabels("${locale}") first`,
    );
    this.name = "ExportLabelsNotLoadedError";
  }
}

function loadedMessages(locale: ExportLocale): Messages {
  const messages = loaded.get(locale);
  if (!messages) throw new ExportLabelsNotLoadedError(locale);
  return messages;
}

/**
 * The strings of `locale` and of Spanish. A code that is no export
 * language has no strings of its own and reads Spanish, as before.
 */
function messagesOf(locale: ExportLocale): {
  own: Messages;
  fallback: Messages;
} {
  const fallback = loadedMessages(FALLBACK);
  if (!isExportLocale(locale)) return { own: {}, fallback };
  return { own: loadedMessages(locale), fallback };
}

const NAMESPACE = "export.pdf";

function subtree(messages: Messages, path: string): unknown {
  let node: unknown = messages;
  for (const part of path.split(".")) {
    if (!node || typeof node !== "object") return undefined;
    node = (node as Messages)[part];
  }
  return node;
}

function lookup(messages: Messages, path: string): string | undefined {
  const node = subtree(messages, path);
  return typeof node === "string" ? node : undefined;
}

export type ExportParams = Record<string, string | number>;
export type Translate = (key: string, params?: ExportParams) => string;

export function interpolate(message: string, params?: ExportParams): string {
  if (!params) return message;
  return message.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

/**
 * The parts of the locale files a generated PDF or Word file prints: the
 * export's own namespace, the convocatoria's wording and its calendar's
 * milestones (createAppTranslator), and the formatting changes' labels and
 * the words of their note (createFormatLabeller, formatNoteWords).
 */
const PRINTED_NAMESPACES = [
  NAMESPACE,
  "convocation",
  "calendar.milestones",
  "common.content.format",
  "common.content.formatted",
  "common.content.formatQuote",
  "common.content.formatSpace",
];

const fingerprints = new Map<ExportLocale, string>();

/**
 * A stable hash of every string a piece in `locale` may print, Spanish
 * fallbacks included: part of each piece's key (package/plan.ts) and of a
 * page map's (pageMap.ts), so a corrected label renders every piece and
 * page map of that language again instead of leaving the old wording in a
 * ZIP or in Drive. Computed once per language, from its loaded strings
 * (loadExportLabels).
 */
export function exportLabelsFingerprint(locale: ExportLocale): string {
  const known = fingerprints.get(locale);
  if (known) return known;
  const { own, fallback } = messagesOf(locale);
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify(
        PRINTED_NAMESPACES.map((path) => [
          subtree(own, path) ?? null,
          subtree(fallback, path) ?? null,
        ]),
      ),
    )
    .digest("hex")
    .slice(0, 16);
  fingerprints.set(locale, fingerprint);
  return fingerprint;
}

/** `t("annex.title")` reads `export.pdf.annex.title`, falling back to Spanish. */
export function createTranslator(locale: ExportLocale): Translate {
  const { own, fallback } = messagesOf(locale);
  return (key, params) => {
    const path = `${NAMESPACE}.${key}`;
    const message = lookup(own, path) ?? lookup(fallback, path) ?? path;
    return interpolate(message, params);
  };
}

/**
 * Any key of the locale files by its full path, falling back to Spanish:
 * for a PDF that says what a page of the platform says (the generated
 * convocatoria reads `convocation.*`), so the two never drift apart.
 */
export function createAppTranslator(locale: ExportLocale): Translate {
  const { own, fallback } = messagesOf(locale);
  return (key, params) => {
    const message = lookup(own, key) ?? lookup(fallback, key) ?? key;
    return interpolate(message, params);
  };
}

/**
 * What a formatting change does, in words: the labels the platform shows
 * next to it (`common.content.format`), so the PDF reads the same.
 */
export function createFormatLabeller(
  locale: ExportLocale,
): (change: FormatChange) => string {
  const { own, fallback } = messagesOf(locale);
  return (change) => {
    const path = `common.content.format.${change.code}`;
    const message = lookup(own, path) ?? lookup(fallback, path);
    return message ? interpolate(message, { value: change.value ?? "" }) : "";
  };
}

/**
 * The other words of a block's format note in the annotated PDF, as the
 * screen's (`common.content`): its opening («Cambia el formato:»), how it
 * quotes the text it changes («de») and what a blank text reads as.
 */
export function formatNoteWords(locale: ExportLocale): {
  formatted?: string;
  quote: (text: string) => string;
  space?: string;
} {
  const { own, fallback } = messagesOf(locale);
  const word = (key: string) =>
    lookup(own, `common.content.${key}`) ??
    lookup(fallback, `common.content.${key}`);
  const quote = word("formatQuote");
  return {
    formatted: word("formatted"),
    quote: (text) => (quote ? interpolate(quote, { text }) : `«${text}»`),
    space: word("formatSpace"),
  };
}

/** «21 de noviembre de 2026» / «21 November 2026», in Madrid. */
export function formatExportDate(date: Date, locale: ExportLocale): string {
  return formatLongDate(date, EXPORT_INTL_LOCALES[locale]);
}

/** «21 de noviembre de 2026 a las 16:40» / «21 November 2026 at 16:40». */
export function formatExportDateTime(date: Date, locale: ExportLocale): string {
  return assemblyDateFormatter(EXPORT_INTL_LOCALES[locale], {
    dateStyle: "long",
    timeStyle: "short",
  }).format(date);
}
