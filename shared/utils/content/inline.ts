import type { Mark } from "../../types/content";
import { isSafeHref } from "./safeHref";

/**
 * A block's text cut into runs by its marks, the one walk every renderer
 * reads (ARQ-14): the screen's HTML (renderInline in render.ts), the PDF's
 * inlines (markedInlines in export/content.ts) and the Word file's runs
 * (markedRuns in export/docxWriter.ts). Each only says how a run looks in
 * its format. Pure: no renderer, no Temml.
 */
export interface InlineRun {
  /** The run's text. */
  text: string;
  /** Where it starts and ends in the text walked. */
  from: number;
  to: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  /**
   * The link marks over the run, in the marks' order. A stored link is
   * always safe (the schema drops the others); `runHref` says which one a
   * run links to.
   */
  links: Mark[];
  /**
   * A formula, drawn as one piece: its source is the run's text, and
   * `whole` is false when the range walked cuts it (a change inside it, in
   * a diff), so half a formula is never drawn. A formula run carries no
   * other mark (the schema keeps them apart).
   */
  formula?: { whole: boolean };
}

/** Marks over [from, to) of the text walked, `offset` shifting them. */
interface LocalMark {
  mark: Mark;
  from: number;
  to: number;
}

/**
 * The runs of `text` with the marks that apply to it; `offset` shifts the
 * marks (the text is a piece of a block's, as a diff's segments are). The
 * formulas are taken out first, in order of their start (one that starts
 * inside an earlier one is left out); the text between them is cut where
 * any other mark starts or ends.
 */
export function inlineRuns(
  text: string,
  marks: readonly Mark[],
  offset = 0,
): InlineRun[] {
  const formulas = marks
    .filter((mark) => mark.type === "formula")
    .map((mark) => ({
      from: Math.max(0, mark.from - offset),
      to: Math.min(text.length, mark.to - offset),
      whole: mark.from - offset >= 0 && mark.to - offset <= text.length,
    }))
    .filter((mark) => mark.from < mark.to)
    .sort((a, b) => a.from - b.from);
  const runs: InlineRun[] = [];
  let at = 0;
  for (const formula of formulas) {
    if (formula.from < at) continue;
    markedRuns(text, marks, offset, at, formula.from, runs);
    runs.push({
      text: text.slice(formula.from, formula.to),
      from: formula.from,
      to: formula.to,
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      links: [],
      formula: { whole: formula.whole },
    });
    at = formula.to;
  }
  markedRuns(text, marks, offset, at, text.length, runs);
  return runs;
}

/** The runs of text[start, end) by its marks other than formulas. */
function markedRuns(
  text: string,
  marks: readonly Mark[],
  offset: number,
  start: number,
  end: number,
  runs: InlineRun[],
): void {
  if (start >= end) return;
  const local: LocalMark[] = marks
    .filter((mark) => mark.type !== "formula")
    .map((mark) => ({
      mark,
      from: Math.max(start, mark.from - offset),
      to: Math.min(end, mark.to - offset),
    }))
    .filter((entry) => entry.from < entry.to);
  const cuts = new Set<number>([start, end]);
  for (const entry of local) {
    cuts.add(entry.from);
    cuts.add(entry.to);
  }
  const points = [...cuts].sort((a, b) => a - b);
  for (let k = 0; k < points.length - 1; k += 1) {
    const from = points[k]!;
    const to = points[k + 1]!;
    const active = local
      .filter((entry) => entry.from <= from && entry.to >= to)
      .map((entry) => entry.mark);
    const has = (type: Mark["type"]) =>
      active.some((mark) => mark.type === type);
    runs.push({
      text: text.slice(from, to),
      from,
      to,
      bold: has("bold"),
      italic: has("italic"),
      underline: has("underline"),
      strike: has("strike"),
      links: active.filter((mark) => mark.type === "link"),
    });
  }
}

/**
 * The address a run links to, the one rule of the three renderers (ARQ-14,
 * owner's decision of 2026-12-16): the first of its links that is safe to
 * follow (isSafeHref), trimmed; null when none is.
 */
export function runHref(run: InlineRun): string | null {
  const href = run.links.find((mark) => isSafeHref(mark.href))?.href;
  return href ? href.trim() : null;
}
