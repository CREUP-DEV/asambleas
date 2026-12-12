import type {
  AmendmentOp,
  Block,
  ChangeKind,
  ReplaceOp,
} from "../../types/content";
import {
  blockFormatOf,
  isBlockFormatOp,
  isValidBlockFormat,
  sameBlockFormat,
  sameMarksOver,
} from "./format";
import { matchesNotAfter } from "./notAfter";
import type { ListedErrorReason } from "../../constants/errorReasons";
import {
  AMENDMENT_MAX_OPS,
  DOCUMENT_MAX_BLOCKS,
} from "../../constants/content";

/** A problem of one op (`index`, or -1 for the whole list). */
export interface OpError {
  index: number;
  reason: Exclude<ListedErrorReason, "inconsistent_counts">;
}

export function indexBlocks(blocks: Block[]): Map<string, number> {
  return new Map(blocks.map((block, index) => [block.id, index]));
}

/** Pure point insertions and empty replacements are both "points". */
export function isPoint(op: Pick<ReplaceOp, "from" | "to">): boolean {
  return op.from === op.to;
}

/**
 * Text order for replacements in one block. At the same offset a point
 * insertion goes before a range that starts there, so the inserted text lands
 * in front of the rewritten passage whatever order the ops arrived in.
 */
export function compareReplaceOps(
  a: Pick<ReplaceOp, "from" | "to">,
  b: Pick<ReplaceOp, "from" | "to">,
): number {
  return a.from - b.from || a.to - b.to;
}

/** Whether the marks of an operation are whole ranges inside its text. */
function marksFit(op: Pick<ReplaceOp, "text" | "marks">): boolean {
  return (op.marks ?? []).every(
    (mark) =>
      Number.isInteger(mark.from) &&
      Number.isInteger(mark.to) &&
      mark.from >= 0 &&
      mark.from <= mark.to &&
      mark.to <= op.text.length,
  );
}

/**
 * Checks that operations are anchored to the base and consistent with each
 * other. An empty array means the amendment can be stored and applied.
 *
 * A replacement may change formatting too (see ReplaceOp): with `marks` it
 * may keep its text, as long as the marks differ from the base's; with
 * `block` it changes the format of its whole block and nothing else.
 */
export function validateOps(base: Block[], ops: AmendmentOp[]): OpError[] {
  const errors: OpError[] = [];
  const index = indexBlocks(base);
  const deleted = new Set<string>();
  const anchors = new Set<string>();
  const newIds = new Set<string>();
  const replacesByBlock = new Map<string, { op: ReplaceOp; index: number }[]>();
  // Block format changes, by block: they take no range of the text.
  const formatsByBlock = new Map<string, number>();

  if (ops.length === 0) {
    errors.push({ index: -1, reason: "empty" });
  }
  // What the body's schema refuses with a bare 400 (MOT-7), said here so
  // the composer names it before sending: more operations than an
  // amendment carries, or more new blocks than a document holds. Only the
  // operations count, never the base, so a stored amendment does not turn
  // invalid as its document grows; only one that added over 3,000 blocks in
  // all (the old schema allowed it in pieces of 200; none is that large).
  const insertedBlocks = ops.reduce(
    (total, op) => total + (op.op === "insert" ? op.blocks.length : 0),
    0,
  );
  if (ops.length > AMENDMENT_MAX_OPS || insertedBlocks > DOCUMENT_MAX_BLOCKS) {
    errors.push({ index: -1, reason: "ops_too_large" });
  }

  ops.forEach((op, i) => {
    if (op.op === "delete") {
      if (op.blockIds.length === 0) {
        errors.push({ index: i, reason: "delete_empty" });
      }
      for (const id of op.blockIds) {
        if (!index.has(id)) errors.push({ index: i, reason: "unknown_block" });
        if (deleted.has(id))
          errors.push({ index: i, reason: "duplicate_delete" });
        deleted.add(id);
      }
      return;
    }

    if (op.op === "insert") {
      const anchorKey = op.afterBlockId ?? "\u0000start";
      if (op.afterBlockId !== null && !index.has(op.afterBlockId)) {
        errors.push({ index: i, reason: "unknown_anchor" });
      }
      if (anchors.has(anchorKey)) {
        errors.push({ index: i, reason: "duplicate_anchor" });
      }
      anchors.add(anchorKey);
      if (op.blocks.length === 0) {
        errors.push({ index: i, reason: "insert_empty" });
      }
      for (const block of op.blocks) {
        if (index.has(block.id) || newIds.has(block.id)) {
          errors.push({ index: i, reason: "duplicate_block_id" });
        }
        newIds.add(block.id);
      }
      return;
    }

    const position = index.get(op.blockId);
    if (position === undefined) {
      errors.push({ index: i, reason: "unknown_block" });
      return;
    }
    const text = base[position]!.text;
    if (
      !Number.isInteger(op.from) ||
      !Number.isInteger(op.to) ||
      op.from < 0 ||
      op.to < op.from ||
      op.to > text.length
    ) {
      errors.push({ index: i, reason: "out_of_range" });
      return;
    }
    if (text.slice(op.from, op.to) !== op.baseText) {
      errors.push({ index: i, reason: "anchor_mismatch" });
    }
    if (isBlockFormatOp(op)) {
      const current = blockFormatOf(base[position]!);
      if (
        op.from !== 0 ||
        op.to !== 0 ||
        op.text !== "" ||
        op.marks !== undefined ||
        !isValidBlockFormat(op.block)
      ) {
        errors.push({ index: i, reason: "format_shape" });
      } else if (!current) {
        errors.push({ index: i, reason: "format_image" });
      } else if (sameBlockFormat(current, op.block)) {
        errors.push({ index: i, reason: "noop" });
      }
      if (formatsByBlock.has(op.blockId)) {
        errors.push({ index: i, reason: "duplicate_format" });
      } else {
        formatsByBlock.set(op.blockId, i);
      }
      return;
    }
    if (!marksFit(op)) {
      errors.push({ index: i, reason: "marks_out_of_range" });
      return;
    }
    if (op.from === op.to && op.text === "") {
      errors.push({ index: i, reason: "noop" });
    }
    if (
      op.text === op.baseText &&
      (op.marks === undefined ||
        sameMarksOver(base[position]!, op.from, op.to, op.marks))
    ) {
      errors.push({ index: i, reason: "noop" });
    }
    const list = replacesByBlock.get(op.blockId) ?? [];
    list.push({ op, index: i });
    replacesByBlock.set(op.blockId, list);
  });

  for (const [blockId, index] of formatsByBlock) {
    if (deleted.has(blockId) && !replacesByBlock.has(blockId)) {
      errors.push({ index, reason: "replace_in_deleted_block" });
    }
  }
  for (const [blockId, list] of replacesByBlock) {
    if (deleted.has(blockId)) {
      errors.push({
        index: list[0]!.index,
        reason: "replace_in_deleted_block",
      });
    }
    const sorted = [...list].sort((a, b) => compareReplaceOps(a.op, b.op));
    for (let k = 1; k < sorted.length; k += 1) {
      const prev = sorted[k - 1]!.op;
      const next = sorted[k]!.op;
      const samePoint =
        isPoint(prev) && isPoint(next) && prev.from === next.from;
      if (prev.to > next.from || samePoint) {
        errors.push({ index: sorted[k]!.index, reason: "overlapping_ops" });
      }
    }
  }

  return errors;
}

export function changeKindOf(op: AmendmentOp): ChangeKind {
  if (op.op === "insert") return "addition";
  if (op.op === "delete") return "suppression";
  // A change of format alone modifies what is there.
  if (isBlockFormatOp(op)) return "modification";
  if (op.from === op.to) return "addition";
  if (op.text === "") return "suppression";
  return "modification";
}

/** The typology of an amendment, as the regulations name it. */
export function changeKinds(ops: AmendmentOp[]): ChangeKind[] {
  const kinds = new Set(ops.map(changeKindOf));
  return (["suppression", "addition", "modification"] as const).filter((k) =>
    kinds.has(k),
  );
}

/** The amendment template's three typologies. */
export type AmendmentTypology = "suppression" | "addition" | "both";

/**
 * The typology the template asks for, from the operations: only removals
 * are a suppression, only insertions an addition, anything else (text
 * replaced, or formatting changed) both. Beside changeKinds, out of the
 * package's PDF builder (ARQ-33).
 */
export function amendmentTypology(
  ops: readonly AmendmentOp[],
): AmendmentTypology {
  const kinds = changeKinds([...ops]);
  if (kinds.length === 1 && kinds[0] === "suppression") return "suppression";
  if (kinds.length === 1 && kinds[0] === "addition") return "addition";
  return "both";
}

/** Ids of every base block an amendment touches, in operation order. */
export function touchedBlockIds(ops: AmendmentOp[]): string[] {
  const ids: string[] = [];
  for (const op of ops) {
    if (op.op === "replace") ids.push(op.blockId);
    else if (op.op === "delete") ids.push(...op.blockIds);
    else if (op.afterBlockId) ids.push(op.afterBlockId);
  }
  return [...new Set(ids)];
}

/**
 * The base block where an amendment first acts, in the order of the text
 * (operations are not stored in that order). Text added before everything
 * counts as the first block.
 */
export function firstTouchedBlockId(
  ops: AmendmentOp[],
  base: Block[],
): string | null {
  if (ops.some((op) => op.op === "insert" && op.afterBlockId === null)) {
    return base[0]?.id ?? null;
  }
  const index = indexBlocks(base);
  const ids = touchedBlockIds(ops);
  let first: string | null = null;
  let position = Number.POSITIVE_INFINITY;
  for (const id of ids) {
    const at = index.get(id);
    if (at !== undefined && at < position) {
      first = id;
      position = at;
    }
  }
  return first ?? ids[0] ?? null;
}

/**
 * Sort key that orders amendments by where they act in the base text.
 * Insertions sort right after their anchor block.
 */
export function positionKey(ops: AmendmentOp[], base: Block[]): number {
  const index = indexBlocks(base);
  let best = Number.POSITIVE_INFINITY;
  for (const op of ops) {
    let key: number;
    if (op.op === "replace") {
      const position = index.get(op.blockId) ?? base.length;
      key = position + op.from / (base[position]?.text.length || 1) / 2;
    } else if (op.op === "delete") {
      key = Math.min(...op.blockIds.map((id) => index.get(id) ?? base.length));
    } else {
      key =
        op.afterBlockId === null
          ? -0.5
          : (index.get(op.afterBlockId) ?? base.length) + 0.75;
    }
    best = Math.min(best, key);
  }
  return best;
}

/** A letter, a digit or `_` right before a global replacement's term. */
const WORD_BEFORE = /[\p{L}\p{N}_]$/u;

/** A letter: the first one of a text says whether it is capitalised. */
const LETTER = /\p{L}/u;
const LETTERS = /\p{L}/gu;
/** A word of two letters or more, to read the case of the text around. */
const LONG_WORDS = /\p{L}{2,}/gu;

const isUpper = (text: string) =>
  text === text.toUpperCase() && text !== text.toLowerCase();

/** In capitals, with two letters or more: «ALUMNADO», «CREUP». */
const inCapitals = (text: string) =>
  (text.match(LETTERS)?.length ?? 0) >= 2 && isUpper(text);

/** Whether the only capital of a text is its first letter: «Estudiantado». */
function onlyFirstCapital(text: string): boolean {
  const letters = text.match(LETTERS) ?? [];
  return (
    letters.length > 0 &&
    isUpper(letters[0]!) &&
    !letters.slice(1).some((letter) => isUpper(letter))
  );
}

/**
 * Whether the text around an occurrence is in capitals, as in a heading
 * («TÍTULO II. DEL ALUMNADO»), and not running text holding an acronym
 * («la CREUP»): the nearest word on either side, of two letters or more,
 * is in capitals, or there is none and the block is not a table cell
 * (a title alone in its block, not «PAS» alone in a cell).
 */
function capitalsAround(block: Block, from: number, to: number): boolean {
  const words = block.text.slice(0, from).match(LONG_WORDS) ?? [];
  const before = words[words.length - 1];
  const after = block.text.slice(to).match(LONG_WORDS)?.[0];
  if (before === undefined && after === undefined) return !block.cell;
  return [before, after].some((word) => word !== undefined && isUpper(word));
}

/**
 * The replacement written in the case of the occurrence it replaces
 * (MOT-6), where that case carries information:
 * - an occurrence in capitals among capitals (a heading) takes it in
 *   capitals («DEL ALUMNADO» → «DEL ESTUDIANTADO»), even when the author
 *   typed the term so; in capitals in running text, it is an acronym and
 *   the replacement goes as typed («el PAS» → «el personal técnico...»);
 * - one that starts with a capital, its first letter capitalised;
 * - a lowercase one, its first letter in lowercase when the author only
 *   capitalised the term and the replacement like a sentence («Alumnado» →
 *   «Estudiantado» on «del alumnado»); else as typed, so a proper noun or
 *   an acronym stays («consejo» → «Consejo», «junta» → «CEA»).
 */
export function replacementCase(
  replacement: string,
  matched: string,
  find: string,
  amongCapitals = true,
): string {
  if (inCapitals(matched)) {
    return amongCapitals ? replacement.toUpperCase() : replacement;
  }
  const first = LETTER.exec(matched)?.[0];
  if (first && isUpper(first)) {
    return replacement.replace(LETTER, (letter) => letter.toUpperCase());
  }
  if (first && onlyFirstCapital(find) && onlyFirstCapital(replacement)) {
    return replacement.replace(LETTER, (letter) => letter.toLowerCase());
  }
  return replacement;
}

/**
 * Builds the replace operations of a global term replacement ("y en lo
 * sucesivo"). Matches whole words, ignoring case, and writes the
 * replacement in the case of each occurrence (`replacementCase`). An
 * occurrence where the replacement already reads is left alone: replacing
 * «Comisión Ejecutiva» with «Comisión Ejecutiva Ampliada» does not touch
 * a «Comisión Ejecutiva Ampliada» the text already has (MOT-6).
 */
export function globalReplaceOps(
  base: Block[],
  find: string,
  replacement: string,
): ReplaceOp[] {
  if (!find) return [];
  const escaped = find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // The word before is checked by matchesNotAfter, not a lookbehind, which
  // Safari before 16.4 cannot parse.
  const pattern = new RegExp(`${escaped}(?![\\p{L}\\p{N}_])`, "giu");
  // Where the term sits inside a replacement that extends it: the text
  // around an occurrence is compared with the whole replacement there.
  const lowerFind = find.toLowerCase();
  const lowerReplacement = replacement.toLowerCase();
  const within: number[] = [];
  if (lowerReplacement.length > lowerFind.length) {
    let at = lowerReplacement.indexOf(lowerFind);
    while (at !== -1) {
      within.push(at);
      at = lowerReplacement.indexOf(lowerFind, at + 1);
    }
  }
  const alreadyReads = (text: string, from: number) =>
    within.some(
      (at) =>
        from >= at &&
        text.slice(from - at, from - at + replacement.length).toLowerCase() ===
          lowerReplacement,
    );
  const ops: ReplaceOp[] = [];
  for (const block of base) {
    for (const match of matchesNotAfter(block.text, pattern, WORD_BEFORE)) {
      const from = match.index;
      const matched = match[0];
      if (alreadyReads(block.text, from)) continue;
      const text = replacementCase(
        replacement,
        matched,
        find,
        capitalsAround(block, from, from + matched.length),
      );
      // A replacement that only changes the case, already met.
      if (text === matched) continue;
      ops.push({
        op: "replace",
        blockId: block.id,
        from,
        to: from + matched.length,
        text,
        baseText: matched,
      });
    }
  }
  return ops;
}
