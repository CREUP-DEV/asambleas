import type { AssemblyType } from "../../constants/assemblyTypes";
import type { Majority, VoteMethod } from "../../constants/domain";
import type { Block, Mark } from "../../types/content";
import { formatLongDate } from "../dates";

/**
 * The approval line of CREUP's Word templates: "Aprobada por [Mayoría] en la
 * 80.ª Asamblea General Ordinaria el [Día] de noviembre de 2026." under the
 * title, or in a regulation its history ("Modificado parcialmente en la 80ª
 * Asamblea General Ordinaria el XX de xxxxxxxxx de 202x."). Presenters leave
 * its placeholders for the Secretaría to fill in once the assembly votes.
 *
 * The import (DocxImport, templateHeader.ts) recognises it and the other
 * placeholders left in the text; the PDF of a document whose final vote
 * approved it writes the line again with the real majority, assembly and
 * date (fillApprovalLines), and leaves an unfilled one out before that.
 * The filled line is document content, so it is always in Spanish.
 */

/** How many leading blocks may hold the approval line. */
export const APPROVAL_LINE_MAX_INDEX = 4;

/** Longest approval line, in words. */
const MAX_APPROVAL_LINE_WORDS = 30;

/**
 * Template placeholders: a bracketed field ("[MAYORÍA]", "[Nº]",
 * "[Ordinaria/Extraordinaria]"; never a numeric reference such as "[1]"),
 * "DD" or "XX" for a number, a run of x for a word ("xxxxxxxxx") and a
 * year left open ("202x"). Loose on purpose: it only reads lines already
 * recognised as approval lines (isUnfilledApprovalLine), whose filling in
 * the PDF and on screen must not change. The rest of an imported text goes
 * through findImportPlaceholders.
 */
const PLACEHOLDER_PATTERN =
  /\[(?!\d+\])[^\]\n]{1,40}\]|\b(?:DD|XX|XXXX)\b|\bx{3,}\b|\b\d{3}x\b/g;

/** The placeholders in a text, each once, in order. */
export function findPlaceholders(text: string): string[] {
  return [...new Set(text.match(PLACEHOLDER_PATTERN) ?? [])];
}

/**
 * What may be a placeholder anywhere in a text: a bracket, a date left as
 * "XX/XX/XXXX" or "DD/MM/AAAA", "DD" or "XX" and "XXXX" alone, a run of x
 * and a year left open ("202x", "20XX"). Each is then read in its context
 * (isImportPlaceholder). No lookbehind: shared code reaches the browser.
 */
const IMPORT_CANDIDATE_PATTERN =
  /\[[^[\]\n]{1,40}\]|\b(?:DD|XX)[/.-](?:MM|XX)[/.-](?:AAAA|YYYY|XXXX|AA|XX)\b|\bXXXX\b|\b(?:DD|XX)\b|\bx{3,}\b|\b\d{3}[xX]\b|\b\d{2}XX\b/g;

/**
 * Brackets of an ordinary text, never a field: an editorial note in a
 * quotation ("[sic]", "[énfasis añadido]") or a bibliography's "[en línea]",
 * read without accents or case.
 */
const EDITORIAL_BRACKET =
  /^(?:sic|en linea|online|consulta|consultado|recurso electronico|enfasis|la cursiva|traduccion|nota del?|n del?)\b/;

/**
 * A template field written in lower case ("[nombre de la universidad]",
 * "[fecha]"), read without accents or case: unlike "[pública]" in a
 * quotation, it names what goes there.
 */
const LOWERCASE_FIELD_BRACKET =
  /^(?:nombre|apellidos?|fecha|dia|mes|ano|numero|lugar|ciudad|cargo|universidad|consejo|organo|importe|cantidad)\b/;

/**
 * An event a Roman ordinal names ("el XX Congreso", "las XX Jornadas"):
 * never "la XX Asamblea", whose number CREUP writes in Arabic numerals, nor
 * a count left open ("XX Consejos de Estudiantes").
 */
const ROMAN_ORDINAL_FOLLOWER =
  /^\s+(?:Congresos?|Jornadas?|Encuentros?|Edici[oó]n|Foros?|Premios?|Aniversario|Simposios?|Seminarios?|Cumbres?|Certamen|Festival|Cursos?|Olimpiadas?|Juegos)\b/;

/**
 * Whether a bare "DD" or "XX" is not a gap but a Roman twenty or an
 * abbreviation: "siglo XX" ("s. XX", "siglos XIX y XX", "XX-XXI"), a Roman
 * ordinal before an event (ROMAN_ORDINAL_FOLLOWER) and "DD.HH.".
 */
function isRomanOrAbbreviation(
  text: string,
  match: string,
  at: number,
): boolean {
  const after = text.slice(at + match.length);
  if (match === "DD") return /^\.\s?HH\b/.test(after);
  const before = text.slice(Math.max(0, at - 16), at);
  if (/(?:\bsiglos?|\bs\.)\s+$/i.test(before)) return true;
  if (/\b[IVXLC]+\s*(?:y|e|o|al?|[-–])\s*$/.test(before)) return true;
  if (/^\s*[-–]\s*[IVXLC]+\b/.test(after)) return true;
  return ROMAN_ORDINAL_FOLLOWER.test(after);
}

/**
 * Whether a candidate is a placeholder where it stands (MOT-12): a bracket
 * opens with a capital or names a known field, is no editorial note
 * ("[Mayoría]", "[Nº]", "[nombre de la universidad]", never "[…]", "[sic]"
 * nor "[en línea]") and is not the capital a quotation changed ("[L]as
 * universidades"); "DD" or "XX" alone always ("el XX de noviembre", "el
 * artículo XX", "n.º XX", "XX euros", "XX días"), except a Roman twenty or
 * an abbreviation (isRomanOrAbbreviation): never "siglo XX", "DD.HH." nor
 * "el XX Congreso".
 */
function isImportPlaceholder(text: string, match: string, at: number): boolean {
  const after = text.slice(at + match.length);
  if (match.startsWith("[")) {
    const inner = normalize(match.slice(1, -1));
    if (/^\p{L}/u.test(after)) return false;
    if (!/^\p{Lu}/u.test(match.slice(1))) {
      return LOWERCASE_FIELD_BRACKET.test(inner);
    }
    return !EDITORIAL_BRACKET.test(inner);
  }
  if (match !== "DD" && match !== "XX") return true;
  return !isRomanOrAbbreviation(text, match, at);
}

/**
 * The placeholders left in an imported text, each once, in order: what the
 * import dialog asks the presenter to fill before sending (DocxImport). A
 * kept approval line is not read with this: its fields are
 * findPlaceholders'.
 */
export function findImportPlaceholders(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(IMPORT_CANDIDATE_PATTERN)) {
    if (isImportPlaceholder(text, match[0], match.index)) found.push(match[0]);
  }
  return [...new Set(found)];
}

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Whether a line is the template's approval line ("Aprobado/a…") or a
 * regulation's history line ("Modificado parcialmente…"), filled in or not.
 */
export function isApprovalLine(text: string): boolean {
  const line = normalize(text);
  return (
    /^(aprobad|modificad)[oa]s? /.test(line) &&
    line.split(" ").length <= MAX_APPROVAL_LINE_WORDS &&
    /\b(asamblea|ago|age|aget|num)\b/.test(line)
  );
}

/** An approval line still waiting for its data. */
export function isUnfilledApprovalLine(block: Block): boolean {
  return (
    !block.cell &&
    (block.type === "paragraph" || block.type === "heading") &&
    isApprovalLine(block.text) &&
    findPlaceholders(block.text).length > 0
  );
}

/** What the filled line says, from the approving final vote. */
export interface ApprovalFill {
  assembly: { number: number; type: AssemblyType };
  vote: {
    method: VoteMethod;
    majority: Majority;
    inFavor: number;
    against: number;
    abstentions: number;
    /** An assent nobody objected to when unanimity was asked. */
    unanimous?: boolean;
    recordedAt: Date;
  };
}

/**
 * What fills a file's approval line: the final vote when it approved the
 * text, or null, which leaves an unfilled line out. One decision for the
 * PDF (pdfBuilder.ts) and the package's Word file (package/build.ts),
 * out of the renderers (ARQ-33); the screen has its own over the DTO
 * (app/composables/document/approvalFill.ts).
 */
export function approvalFill(
  vote: (ApprovalFill["vote"] & { result: string }) | null | undefined,
  assembly: { number: number; type: AssemblyType },
): ApprovalFill | null {
  return vote?.result === "approved"
    ? { assembly: { number: assembly.number, type: assembly.type }, vote }
    : null;
}

/** Each type's full name, as document content writes it (always Spanish). */
export const ASSEMBLY_NAMES: Record<AssemblyType, string> = {
  AGO: "Asamblea General Ordinaria",
  AGE: "Asamblea General Extraordinaria",
  AGET: "Asamblea General Extraordinaria Telemática",
};

const MAJORITY_NAMES: Record<Majority, string> = {
  simple: "mayoría simple",
  absolute: "mayoría absoluta",
  two_thirds: "mayoría de dos tercios",
};

/**
 * "asentimiento", "unanimidad" or the majority it needed. An assent reads
 * "unanimidad" once unanimity was asked and nobody objected; a counted vote,
 * when nobody voted against or abstained (isUnanimousVote in the control
 * sheet words it the same way).
 */
function approvedBy(vote: ApprovalFill["vote"]): string {
  if (vote.method === "assent") {
    return vote.unanimous ? "unanimidad" : "asentimiento";
  }
  if (vote.inFavor > 0 && vote.against === 0 && vote.abstentions === 0) {
    return "unanimidad";
  }
  return MAJORITY_NAMES[vote.majority];
}

/**
 * The line written again with the vote's data, keeping its own opening
 * ("Aprobada", "Modificado parcialmente"): "Aprobada por mayoría simple en
 * la 80.ª Asamblea General Ordinaria el 21 de noviembre de 2026."
 */
export function filledApprovalText(text: string, fill: ApprovalFill): string {
  const opening =
    text
      .trim()
      .match(/^(aprobad[oa]s?|modificad[oa]s?(?:\s+parcialmente)?)/iu)?.[1] ??
    "Aprobado";
  const assembly = `${fill.assembly.number}.ª ${ASSEMBLY_NAMES[fill.assembly.type]}`;
  const by = /^aprobad/i.test(opening) ? ` por ${approvedBy(fill.vote)}` : "";
  return `${opening}${by} en la ${assembly} el ${formatLongDate(fill.vote.recordedAt, "es-ES")}.`;
}

/** The marks that covered the whole old line, stretched over the new one. */
function wholeLineMarks(block: Block, length: number): Mark[] {
  return (block.marks ?? [])
    .filter(
      (mark) => mark.from <= 0 && mark.to >= block.text.length && !mark.href,
    )
    .map((mark) => ({ ...mark, from: 0, to: length }));
}

/**
 * The text as a PDF shows it: with `fill` (the final vote approved it) the
 * unfilled approval lines among the first blocks say what was voted; without
 * it they are left out, since nothing was approved yet. Lines already filled
 * in by hand stay as they are. `filled` counts the lines written. Blank
 * lines (a Word import keeps them) do not count among the first blocks.
 */
export function fillApprovalLines(
  blocks: Block[],
  fill: ApprovalFill | null,
): { blocks: Block[]; filled: number } {
  let filled = 0;
  let index = 0;
  const out: Block[] = [];
  blocks.forEach((block) => {
    const blank = block.text === "" && !block.cell && block.type !== "image";
    const position = index;
    if (!blank) index += 1;
    if (position >= APPROVAL_LINE_MAX_INDEX || !isUnfilledApprovalLine(block)) {
      out.push(block);
      return;
    }
    if (!fill) return;
    const text = filledApprovalText(block.text, fill);
    const marks = wholeLineMarks(block, text.length);
    out.push({ ...block, text, marks });
    filled++;
  });
  return { blocks: out, filled };
}
