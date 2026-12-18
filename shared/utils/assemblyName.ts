import type { LocaleCode } from "../constants/locales";

/**
 * How an assembly is named (ARQ-47): its ordinal in each language, its short
 * name («80.ª AGO») and its full name («80.ª Asamblea General Ordinaria»).
 * Moved out of slug.ts, where nobody looked for it; shared/utils is
 * auto-imported, so the names live only here (no re-export from slug.ts).
 */

/** English ordinal suffix: 1st, 2nd, 3rd, 4th, 11th to 13th, 21st, 111th. */
function englishOrdinal(value: number): string {
  const mod100 = value % 100;
  const suffix =
    mod100 >= 11 && mod100 <= 13
      ? "th"
      : (({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[
          value % 10
        ] ?? "th");
  return `${value}${suffix}`;
}

/**
 * How each language abbreviates the ordinal of an assembly (a feminine noun
 * where it has gender): Spanish and Galician «80.ª», English «80th», Catalan
 * and Valencian «80a» (the IEC's abbreviation, written without superscript
 * so it reads the same in every font and export), Basque «80.». Keyed by
 * LocaleCode so a new language cannot be added without its form.
 */
const ASSEMBLY_ORDINALS: Record<LocaleCode, (value: number) => string> = {
  es: (value) => `${value}.ª`,
  en: englishOrdinal,
  ca: (value) => `${value}a`,
  eu: (value) => `${value}.`,
  gl: (value) => `${value}.ª`,
  val: (value) => `${value}a`,
};

/** An assembly's ordinal in `locale`: «80.ª», «80th», «80a», «80.». */
export function assemblyOrdinal(value: number, locale: LocaleCode): string {
  return ASSEMBLY_ORDINALS[locale](value);
}

/**
 * An assembly's short name for display in `locale` («80.ª AGO», «80th AGO»,
 * «80a AGO», «80. AGO»): screens follow the UI language, exports the export
 * language. The acronym never changes.
 */
export function formatAssemblyOrdinal(
  assembly: { number: number; type: string },
  locale: LocaleCode,
): string {
  return `${assemblyOrdinal(assembly.number, locale)} ${assembly.type}`;
}

/**
 * An assembly's full name in `locale` («80.ª Asamblea General Ordinaria»,
 * «80th Ordinary General Assembly»): its ordinal and the name of its type,
 * which the caller passes already translated (shared/ loads no locale file).
 * The one way to write it (ARQ-47): the convocatoria's heading and title, the
 * package's PDF. Official text in Spanish keeps its own wording
 * (approvalLine.ts, agreementsRecord.ts).
 */
export function formatAssemblyFullName(
  assembly: { number: number },
  locale: LocaleCode,
  typeName: string,
): string {
  return `${assemblyOrdinal(assembly.number, locale)} ${typeName}`;
}

/**
 * The Spanish short name («80.ª AGO»), whatever the reader's language: for
 * official and structural text only (the acta de acuerdos, the approval
 * line, signed PDFs, audit and stored data). Anything a reader sees in
 * their language goes through formatAssemblyOrdinal.
 */
export function formatAssemblyLabel(assembly: {
  number: number;
  type: string;
}): string {
  return formatAssemblyOrdinal(assembly, "es");
}
