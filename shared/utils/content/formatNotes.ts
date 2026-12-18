import type {
  ConsolidatedBlock,
  FormatChange,
  Segment,
} from "../../types/content";

/**
 * What an annotated text says about a change of format (ARQ-14): which
 * changes it marks, and the words of the note at the end of the block that
 * names them. The model of the annotated views, read by the screen's HTML
 * (renderAnnotated in render.ts) and the annotated PDF (annotatedToPdf in
 * export/content.ts), so neither renderer owns it. Pure: no renderer.
 */

/**
 * Whether a change of format inside a block is shown. One on blank text
 * alone (a space losing its strike) has nothing to show: it is told only
 * when it is the block's one change, and otherwise goes with the changes
 * around it (it is still applied).
 */
export function isShownFormatSegment(
  block: Pick<ConsolidatedBlock, "segments" | "format" | "status">,
  segment: Segment,
): boolean {
  if (!segment.format || !segment.source || segment.removed) return false;
  if (segment.text.trim() !== "") return true;
  if (block.status !== "kept" || block.format) return false;
  return !block.segments.some(
    (other) =>
      other !== segment &&
      other.source !== undefined &&
      other.source !== null &&
      (other.removed || !other.format || other.text.trim() !== ""),
  );
}

/** What some changes of format do, in words, joined: "pasa a negrita, …". */
export function formatChangeWords(
  changes: readonly FormatChange[],
  describe: ((change: FormatChange) => string) | undefined,
): string {
  if (!describe) return "";
  return changes
    .map((change) => describe(change))
    .filter(Boolean)
    .join(", ");
}

/** Longest text a format note quotes before cutting it with an ellipsis. */
const FORMAT_QUOTE_MAX = 40;

/** How a format note names the text it changes. */
export interface FormatQuoteWords {
  /** The quoted text: «de». */
  quote?: (text: string) => string;
  /** What a blank text reads as: "espacio". */
  space?: string;
}

/** The text a format note names: "«de»", cut when long. */
export function formatNoteQuote(
  text: string,
  words: FormatQuoteWords | undefined,
): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const shown = flat
    ? flat.length > FORMAT_QUOTE_MAX
      ? `${flat.slice(0, FORMAT_QUOTE_MAX - 1).trimEnd()}…`
      : flat
    : (words?.space ?? " ");
  return words?.quote?.(shown) ?? `«${shown}»`;
}
