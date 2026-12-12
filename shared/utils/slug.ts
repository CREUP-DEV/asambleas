import type { LocaleCode } from "../constants/locales";

/**
 * Room for the whole title of nearly every document, so the URL rarely
 * stops mid-phrase ("...-centrado-en-el").
 */
export const SLUG_MAX_LENGTH = 200;

/**
 * URL slug of a title: lower case ASCII words joined by hyphens, at most
 * SLUG_MAX_LENGTH characters. A long title is cut after its last whole word
 * ("...a-las-lenguas", never "...a-las-lengu"), unless its first word alone
 * is longer than the limit.
 */
export function slugify(text: string): string {
  const slug = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (slug.length <= SLUG_MAX_LENGTH) return slug;
  const cut = slug.slice(0, SLUG_MAX_LENGTH + 1);
  const lastBreak = cut.lastIndexOf("-");
  return lastBreak > 0
    ? cut.slice(0, lastBreak)
    : slug.slice(0, SLUG_MAX_LENGTH);
}

/** Words used by the document routes themselves. */
export const RESERVED_DOCUMENT_SLUGS: ReadonlySet<string> = new Set([
  "nuevo",
  "new",
  "documentos",
  "documents",
]);

/**
 * The URL slug of a document titled `title`: slugify(title), or the first of
 * its -2, -3... that is neither taken in the assembly nor reserved.
 */
export function pickDocumentSlug(
  title: string,
  taken: ReadonlySet<string>,
): string {
  const base = slugify(title) || "documento";
  const isFree = (slug: string) =>
    !taken.has(slug) && !RESERVED_DOCUMENT_SLUGS.has(slug);
  if (isFree(base)) return base;
  let suffix = 2;
  while (!isFree(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/**
 * The slug each document of an assembly gets from its current title, given
 * in creation order (`drizzle/reslug-documents.ts`): each takes the first
 * free one among those settled before it. Only the ones that change.
 */
export function planDocumentSlugs(
  rows: readonly { id: string; slug: string; title: string }[],
): { id: string; from: string; to: string }[] {
  const taken = new Set<string>();
  const changes: { id: string; from: string; to: string }[] = [];
  for (const row of rows) {
    const to = pickDocumentSlug(row.title, taken);
    taken.add(to);
    if (to !== row.slug) changes.push({ id: row.id, from: row.slug, to });
  }
  return changes;
}

export function buildAssemblySlug(assembly: {
  number: number;
  type: string;
}): string {
  return `${assembly.number}-${assembly.type.toLowerCase()}`;
}

export function parseAssemblySlug(
  value: string | undefined,
): { number: number; type: "AGO" | "AGE" | "AGET" } | null {
  const match = value?.match(/^(\d+)-(ago|age|aget)$/i);
  if (!match) return null;

  return {
    number: Number(match[1]),
    type: match[2]!.toUpperCase() as "AGO" | "AGE" | "AGET",
  };
}

/**
 * The URL slug of every agenda item of an assembly, by id: slugify(title),
 * with -2, -3... where two items share it. Computed from every item with its
 * real title, so everyone gets the same slug for the same item; the earlier
 * created item keeps the plain one, so a new item never moves another's
 * link. Never stored: renaming an item changes its link.
 */
export function agendaItemSlugs(
  rows: readonly { id: string; title: string; createdAt: Date | string }[],
): Map<string, string> {
  const ordered = [...rows].sort(
    (a, b) =>
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const taken = new Set<string>();
  const slugs = new Map<string, string>();
  for (const row of ordered) {
    const base = slugify(row.title) || "punto";
    let slug = base;
    for (let suffix = 2; taken.has(slug); suffix += 1) {
      slug = `${base}-${suffix}`;
    }
    taken.add(slug);
    slugs.set(row.id, slug);
  }
  return slugs;
}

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
