import type {
  AmendmentInput,
  Block,
  BlockFormat,
  ConsolidatedBlock,
  ConsolidationConflict,
  ConsolidationResult,
  Mark,
  ReplaceOp,
  Segment,
} from "../../types/content";
import {
  blockFormatChanges,
  blockFormatOf,
  coverageToMarks,
  isBlockFormatOp,
  isMarksOnlyOp,
  markChanges,
  markCoverage,
  normalizeBlockFormat,
} from "./format";
import {
  copyShape,
  fragmentListStarts,
  handedOnListStarts,
  orderedListNumbers,
  struckListNext,
} from "./lists";
import { compareReplaceOps, validateOps } from "./ops";
import { isHardOverlap, overlapBetween } from "./overlaps";

type SourcedReplace = ReplaceOp & { source: string };

/**
 * Maps a position of the base text to the consolidated text. `assoc` decides
 * which side of an insertion (or of a replaced range) the position lands on:
 * -1 keeps it before, 1 moves it after. `ops` come in text order
 * (compareReplaceOps); several insertions at the position (two amendments
 * adding at one point, MOT-9) count as one: -1 keeps it before all of
 * them, 1 moves it after all of them.
 */
export function mapPosition(
  position: number,
  ops: Pick<ReplaceOp, "from" | "to" | "text">[],
  assoc: -1 | 1,
): number {
  let delta = 0;
  for (const op of ops) {
    const pureInsertHere = op.from === op.to && op.from === position;
    if (op.to <= position && !pureInsertHere) {
      delta += op.text.length - (op.to - op.from);
      continue;
    }
    if (pureInsertHere) {
      if (assoc < 0) return position + delta;
      delta += op.text.length;
      continue;
    }
    if (op.from < position) {
      return assoc < 0 ? op.from + delta : op.from + delta + op.text.length;
    }
    return position + delta;
  }
  return position + delta;
}

/** The base marks after the replacements, following the text they sit on. */
export function mapMarks(
  marks: Mark[],
  ops: Pick<ReplaceOp, "from" | "to" | "text">[],
): Mark[] {
  return marks
    .map((mark) => ({
      ...mark,
      from: mapPosition(mark.from, ops, 1),
      to: mapPosition(mark.to, ops, -1),
    }))
    .filter((mark) => mark.from < mark.to);
}

/**
 * The marks of a block after its replacements (sorted, none of them a block
 * format change). Base marks follow the text; where an operation brings its
 * own `marks`, its new text takes exactly those. A block no operation
 * formats keeps its marks as they were mapped, untouched.
 */
export function resolveMarks(
  block: Pick<Block, "marks">,
  ops: Pick<ReplaceOp, "from" | "to" | "text" | "marks">[],
): Mark[] {
  const mapped = mapMarks(block.marks, ops);
  if (!ops.some((op) => op.marks !== undefined)) return mapped;

  let length = 0;
  let cursor = 0;
  const placed: { at: number; op: (typeof ops)[number] }[] = [];
  for (const op of ops) {
    length += Math.max(0, op.from - cursor);
    placed.push({ at: length, op });
    length += op.text.length;
    cursor = Math.max(cursor, op.to);
  }
  // Marks never reach past the text, so its end needs no measuring.
  const end = Math.max(length, ...mapped.map((mark) => mark.to));
  const coverage = markCoverage(mapped, end);
  for (const { at, op } of placed) {
    if (op.marks === undefined) continue;
    const own = markCoverage(op.marks, op.text.length);
    coverage.forEach((row, type) => {
      for (let i = 0; i < op.text.length; i += 1) row[at + i] = own[type]![i]!;
    });
  }
  return coverageToMarks(coverage);
}

function buildSegments(block: Block, ops: SourcedReplace[]): Segment[] {
  const segments: Segment[] = [];
  const push = (segment: Segment) => {
    if (segment.text === "") return;
    const last = segments[segments.length - 1];
    if (
      last &&
      !last.format &&
      !segment.format &&
      last.source === segment.source &&
      Boolean(last.removed) === Boolean(segment.removed)
    ) {
      last.text += segment.text;
    } else {
      segments.push(segment);
    }
  };

  let cursor = 0;
  for (const op of ops) {
    push({ text: block.text.slice(cursor, op.from), source: null });
    if (isMarksOnlyOp(op)) {
      // The text stays: striking it and writing it again would not say what
      // changes, so the segment carries the change itself.
      push({
        text: op.text,
        source: op.source,
        format: markChanges(block, op),
      });
    } else {
      push({ text: op.baseText, source: op.source, removed: true });
      push({ text: op.text, source: op.source });
    }
    cursor = op.to;
  }
  push({ text: block.text.slice(cursor), source: null });
  return segments;
}

function cleanText(segments: Segment[]): string {
  return segments
    .filter((segment) => !segment.removed)
    .map((segment) => segment.text)
    .join("");
}

/**
 * Applies approved amendments to the frozen base, in the given order.
 *
 * An amendment that is invalid against the base, or that collides with one
 * already applied (same text, or a block another removed), is skipped and
 * reported as a conflict: nothing is ever applied fuzzily. Insertions after
 * the same anchor follow the given order, and so do insertions of text at
 * the same point of a block (the sort of its replacements is stable).
 *
 * Returns the clean blocks to store as the consolidated version and an
 * annotated copy where every segment names the amendment that produced it.
 */
export function consolidate(
  base: Block[],
  amendments: AmendmentInput[],
): ConsolidationResult {
  const applied: AmendmentInput[] = [];
  const conflicts: ConsolidationConflict[] = [];

  for (const amendment of amendments) {
    if (validateOps(base, amendment.ops).length > 0) {
      conflicts.push({ amendmentId: amendment.id, conflictsWith: [] });
      continue;
    }
    const collisions = applied
      .filter((other) =>
        isHardOverlap(overlapBetween(other.ops, amendment.ops)),
      )
      .map((other) => other.id);
    if (collisions.length > 0) {
      conflicts.push({ amendmentId: amendment.id, conflictsWith: collisions });
      continue;
    }
    applied.push(amendment);
  }

  const replaces = new Map<string, SourcedReplace[]>();
  const formats = new Map<string, { source: string; format: BlockFormat }>();
  const deletedBy = new Map<string, string>();
  const insertsAfter = new Map<string, { source: string; blocks: Block[] }[]>();

  for (const amendment of applied) {
    for (const op of amendment.ops) {
      if (op.op === "replace" && isBlockFormatOp(op)) {
        formats.set(op.blockId, {
          source: amendment.id,
          format: normalizeBlockFormat(op.block!),
        });
      } else if (op.op === "replace") {
        const list = replaces.get(op.blockId) ?? [];
        list.push({ ...op, source: amendment.id });
        replaces.set(op.blockId, list);
      } else if (op.op === "delete") {
        op.blockIds.forEach((id) => deletedBy.set(id, amendment.id));
      } else {
        const key = op.afterBlockId ?? "\u0000start";
        const list = insertsAfter.get(key) ?? [];
        list.push({ source: amendment.id, blocks: op.blocks });
        insertsAfter.set(key, list);
      }
    }
  }

  const annotated: ConsolidatedBlock[] = [];
  const pushInserted = (key: string) => {
    for (const insert of insertsAfter.get(key) ?? []) {
      for (const block of insert.blocks) {
        annotated.push({
          id: block.id,
          type: block.type,
          level: block.level,
          list: block.list,
          marker: block.marker,
          start: block.start,
          cell: block.cell,
          align: block.align,
          pageBreak: block.pageBreak,
          annex: block.annex,
          image: block.image,
          segments: [{ text: block.text, source: insert.source }],
          marks: block.marks,
          status: "inserted",
          source: insert.source,
        });
      }
    }
  };

  pushInserted("\u0000start");
  for (const block of base) {
    const deleter = deletedBy.get(block.id);
    if (deleter) {
      annotated.push({
        id: block.id,
        type: block.type,
        level: block.level,
        list: block.list,
        marker: block.marker,
        start: block.start,
        cell: block.cell,
        align: block.align,
        pageBreak: block.pageBreak,
        annex: block.annex,
        image: block.image,
        segments: [{ text: block.text, source: deleter, removed: true }],
        marks: [],
        status: "deleted",
        source: deleter,
      });
    } else {
      const ops = (replaces.get(block.id) ?? []).sort(compareReplaceOps);
      const kept: ConsolidatedBlock = {
        id: block.id,
        type: block.type,
        level: block.level,
        list: block.list,
        marker: block.marker,
        start: block.start,
        cell: block.cell,
        align: block.align,
        pageBreak: block.pageBreak,
        annex: block.annex,
        image: block.image,
        segments: buildSegments(block, ops),
        marks: resolveMarks(block, ops),
        status: "kept",
        source: null,
      };
      const formatted = formats.get(block.id);
      const before = blockFormatOf(block);
      if (formatted && before) {
        // The block shows its new format; the cell it sits in stays.
        const { format } = formatted;
        kept.type = format.type;
        kept.level = format.level;
        kept.list = format.list;
        kept.marker = format.marker;
        kept.start = format.start;
        kept.align = format.align;
        kept.pageBreak = format.pageBreak;
        kept.annex = format.annex;
        kept.format = {
          source: formatted.source,
          changes: blockFormatChanges(before, format),
        };
      }
      annotated.push(kept);
    }
    pushInserted(block.id);
  }

  // A deleted ordered item that started its list again hands its number on
  // to the next item, as the diff and the PDF number them.
  const remains = (block: ConsolidatedBlock) => block.status !== "deleted";
  const handed = handedOnListStarts(annotated, remains);
  const blocks: Block[] = annotated.filter(remains).map((block) => {
    const result: Block = {
      id: block.id,
      type: block.type,
      text: cleanText(block.segments),
      marks: block.marks,
    };
    const start = handed.get(block.id);
    return copyShape(start === undefined ? block : { ...block, start }, result);
  });

  return {
    annotated,
    blocks,
    applied: applied.map((amendment) => amendment.id),
    conflicts,
  };
}

/**
 * Preview of a single amendment over the base: only the blocks it touches,
 * plus the blocks it inserts, with removed text kept for the diff view.
 *
 * Its ordered items carry the numbers they have in the whole diff (the one
 * the PDF lays out, where deleted items take none): the first of each run
 * of contiguous blocks, and any other the fragment alone would number
 * otherwise, get that number as `start` (fragmentListStarts), so an
 * amendment to "k)" reads "k)" and a run does not carry on the numbers of
 * the run before it. A deleted item that begins a run gets the number the
 * next item of its list shows, so it opens a list of its own too. The first
 * block of every run but the first carries `gapBefore`: text is left out
 * there, and the renders say so («[…]»).
 */
export function previewAmendment(
  base: Block[],
  amendment: AmendmentInput,
  context = 0,
): FragmentBlock[] {
  const { annotated } = consolidate(base, [amendment]);
  const touched = annotated
    .map((block, i) => ({ block, i }))
    .filter(
      ({ block }) =>
        block.status !== "kept" ||
        block.format !== undefined ||
        block.segments.some((segment) => segment.source !== null),
    )
    .map(({ i }) => i);
  if (touched.length === 0) return [];
  return annotatedFragment(annotated, touched, context);
}

/**
 * A block of a fragment of a text. `gapBefore`: text of the whole is left
 * out before it (it opens a run that does not follow the one before).
 */
export type FragmentBlock = ConsolidatedBlock & { gapBefore?: boolean };

/**
 * The blocks at `indices` of an annotated text, with `context` neighbours
 * on each side, numbered as they read in the whole text. The first block of
 * each run after the first is marked `gapBefore`.
 */
export function annotatedFragment(
  annotated: ConsolidatedBlock[],
  indices: number[],
  context = 0,
): FragmentBlock[] {
  const keep = new Set<number>();
  for (const i of indices) {
    for (let k = i - context; k <= i + context; k += 1) {
      if (k >= 0 && k < annotated.length) keep.add(k);
    }
  }
  const counted = (block: ConsolidatedBlock) => block.status !== "deleted";
  const numbers = orderedListNumbers(annotated, counted);
  const fragment: ConsolidatedBlock[] = [];
  const runStarts = new Set<number>();
  annotated.forEach((block, i) => {
    if (!keep.has(i)) return;
    if (!keep.has(i - 1)) runStarts.add(fragment.length);
    fragment.push(block);
  });
  const starts = fragmentListStarts(fragment, numbers, {
    counted,
    runStarts,
    struckNext: struckListNext(annotated, counted),
  });
  return fragment.map((block, i): FragmentBlock => {
    const start = starts.get(block.id);
    const shaped = start === undefined ? block : { ...block, start };
    return i > 0 && runStarts.has(i) ? { ...shaped, gapBefore: true } : shaped;
  });
}
