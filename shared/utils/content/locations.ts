import type { AmendmentOp, Block } from "../../types/content";
import { clampListLevel } from "../../types/content";
import { formatListNumber, markerOf, orderedListNumbers } from "./lists";
import { firstTouchedBlockId } from "./ops";

/**
 * Where an amendment acts and where a block sits, out of the renderers
 * (ARQ-33): the package's amendment PDF (packagePdf.ts) asks for the first
 * (amendmentLocations), the screens for the second (blockLabels, through
 * useBlockLabels), and any other view that names the place can read the
 * same rules. Pure: no renderer, no I/O.
 */

/** Where a location starts when it has no heading of its own. */
export type AmendmentLocation =
  | { kind: "section"; headings: string[] }
  | { kind: "passage"; text: string }
  | { kind: "start" };

const LOCATION_HEADING_MAX = 90;
const LOCATION_PASSAGE_MAX = 60;

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/**
 * The "título o sección" of each place an amendment changes: the headings
 * above it (the section, then the article...), or the start of the passage
 * when no heading comes before it. In operation order, each place once.
 */
export function amendmentLocations(
  base: readonly Block[],
  ops: readonly AmendmentOp[],
): AmendmentLocation[] {
  const index = new Map(base.map((block, i) => [block.id, i]));
  const anchors: (number | null)[] = [];
  for (const op of ops) {
    if (op.op === "replace") anchors.push(index.get(op.blockId) ?? null);
    else if (op.op === "delete") {
      const first = op.blockIds
        .map((id) => index.get(id))
        .find((i) => i !== undefined);
      anchors.push(first ?? null);
    } else {
      anchors.push(
        op.afterBlockId === null ? -1 : (index.get(op.afterBlockId) ?? null),
      );
    }
  }

  const seen = new Set<string>();
  const locations: AmendmentLocation[] = [];
  for (const anchor of anchors) {
    if (anchor === null) continue;
    let location: AmendmentLocation;
    if (anchor < 0) location = { kind: "start" };
    else {
      const headings: string[] = [];
      let above = Number.POSITIVE_INFINITY;
      for (let i = anchor; i >= 0 && above > 1; i -= 1) {
        const block = base[i]!;
        if (block.type !== "heading") continue;
        const level = block.level ?? 1;
        if (level >= above || !block.text.trim()) continue;
        headings.unshift(clip(block.text, LOCATION_HEADING_MAX));
        above = level;
      }
      location =
        headings.length > 0
          ? { kind: "section", headings }
          : {
              kind: "passage",
              text: clip(base[anchor]!.text, LOCATION_PASSAGE_MAX),
            };
    }
    const key = JSON.stringify(location);
    if (seen.has(key)) continue;
    seen.add(key);
    locations.push(location);
  }
  return locations;
}

// Block labels ----------------------------------------------------------------

/** How long a heading may be in a block's label before it is shortened. */
const LABEL_HEADING_MAX = 80;

/**
 * A heading as a block's label names it: whitespace collapsed and, past
 * LABEL_HEADING_MAX characters, cut at the last word that fits (at the limit
 * when no space falls in its second half) and closed with «…», so a cut
 * never reads as the whole heading.
 */
export function labelHeading(text: string): string | null {
  const heading = text.trim().replace(/\s+/g, " ");
  if (!heading) return null;
  if (heading.length <= LABEL_HEADING_MAX) return heading;
  const head = heading.slice(0, LABEL_HEADING_MAX);
  // One character more: a space right after the limit ends a whole word.
  const space = heading.slice(0, LABEL_HEADING_MAX + 1).lastIndexOf(" ");
  const cut = space >= LABEL_HEADING_MAX / 2 ? heading.slice(0, space) : head;
  return `${cut.replace(/[\s.,;:·–-]+$/u, "")}…`;
}

/**
 * Assemblies ending on or after this instant label blocks by kind
 * (blockLabels' `byKind`, MOT-10): «apartado k)», «tabla · fila N», and
 * «párrafo N» counting only paragraphs outside lists and tables. Earlier
 * ones, the closed 80.ª AGO among them, keep «párrafo N» counting every
 * block, as they were read. Compared with the assembly's end date, as
 * WITHDRAWN_KEEPS_NUMBER_FROM.
 */
export const BLOCK_LABELS_BY_KIND_FROM = "2026-12-13T00:00:00+01:00";

/**
 * Whether an assembly ending on `assemblyEndDate` labels blocks by kind
 * (BLOCK_LABELS_BY_KIND_FROM). False without a date or with one that does
 * not parse, so a screen that cannot tell keeps the old labels.
 */
export function blockLabelsByKind(
  assemblyEndDate: Date | string | null | undefined,
): boolean {
  if (!assemblyEndDate) return false;
  const end = new Date(assemblyEndDate).getTime();
  return Number.isFinite(end) && end >= Date.parse(BLOCK_LABELS_BY_KIND_FROM);
}

/**
 * Where a block sits, for a human: the nearest preceding heading (null
 * before the first) and, under it, one of
 * - `paragraph`: its ordinal (0 for the heading itself, or for a block that
 *   only the heading places);
 * - `item`: with `byKind`, the number of the ordered list item it is or
 *   lies in, with those of the items it is nested in: "k)", "2.b)", "1.3";
 * - `row` (and `table`, when the heading has more than one): with
 *   `byKind`, the row of a table cell, counted from the table's first.
 */
export interface BlockLabel {
  heading: string | null;
  paragraph: number;
  item?: string;
  row?: number;
  table?: number;
}

/**
 * Human references for blocks: the nearest preceding heading and the
 * paragraph's ordinal under it, e.g. { heading: "3. Devolución", paragraph: 2 }.
 * A long heading is shortened with «…» (labelHeading).
 *
 * Without `byKind`, every block that is not a heading counts as a paragraph,
 * as assemblies before BLOCK_LABELS_BY_KIND_FROM were read. With it (MOT-10):
 * an ordered list item, or a bullet inside one, takes the item's number
 * (`item`); a table cell takes its row (`row`, and `table` when the heading
 * has several); an image takes no number; and only the remaining blocks
 * (paragraphs, quotes, formulas, bullets outside any ordered item) count as
 * paragraphs.
 */
export function blockLabels(
  blocks: Block[],
  options: { byKind?: boolean } = {},
): Map<string, BlockLabel> {
  const labels = new Map<string, BlockLabel>();
  let heading: string | null = null;
  let paragraph = 0;
  if (!options.byKind) {
    for (const block of blocks) {
      if (block.type === "heading") {
        heading = labelHeading(block.text);
        paragraph = 0;
        labels.set(block.id, { heading, paragraph: 0 });
        continue;
      }
      paragraph += 1;
      labels.set(block.id, { heading, paragraph });
    }
    return labels;
  }

  const numbers = orderedListNumbers(blocks);
  // The labels of the open ordered items, by level ("" for a bullet).
  let chain: string[] = [];
  // Tables under the current heading: the last one's id, its rows so far.
  let tables = 0;
  let table = "";
  let rows: string[] = [];
  // Cell labels of the current heading: `table` says which only when the
  // heading has several.
  let cells: BlockLabel[] = [];
  const closeSection = () => {
    if (tables > 1) return;
    for (const label of cells) delete label.table;
  };
  for (const block of blocks) {
    if (block.type === "heading") {
      closeSection();
      heading = labelHeading(block.text);
      paragraph = 0;
      chain = [];
      tables = 0;
      table = "";
      cells = [];
      labels.set(block.id, { heading, paragraph: 0 });
      continue;
    }
    if (block.cell) {
      chain = [];
      if (block.cell.table !== table) {
        table = block.cell.table;
        tables += 1;
        rows = [];
      }
      if (!rows.includes(block.cell.row)) rows.push(block.cell.row);
      const label: BlockLabel = {
        heading,
        paragraph: 0,
        row: rows.indexOf(block.cell.row) + 1,
        table: tables,
      };
      cells.push(label);
      labels.set(block.id, label);
      continue;
    }
    table = "";
    if (block.type === "list_item") {
      const level = clampListLevel(block.level);
      chain = chain.slice(0, level);
      while (chain.length < level) chain.push("");
      const n = numbers.get(block.id);
      chain.push(n === undefined ? "" : formatListNumber(n, markerOf(block)));
      const item = chain.filter(Boolean).join("").replace(/\.$/, "");
      if (item) {
        labels.set(block.id, { heading, paragraph: 0, item });
        continue;
      }
    } else {
      chain = [];
    }
    if (block.type === "image") {
      labels.set(block.id, { heading, paragraph: 0 });
      continue;
    }
    paragraph += 1;
    labels.set(block.id, { heading, paragraph });
  }
  closeSection();
  return labels;
}

/**
 * A block's label as one line, «3. Devolución · párrafo 2», with the words
 * of the reader's language. Only the heading for a block its heading alone
 * places; null when nothing places it.
 */
export function blockLabelText(
  label: BlockLabel | null | undefined,
  words: BlockLabelWords,
): string | null {
  if (!label) return null;
  return (
    [label.heading, blockLabelPlace(label, words)]
      .filter(Boolean)
      .join(" · ") || null
  );
}

/** The words a block's label is written with (blockLabelText). */
export interface BlockLabelWords {
  paragraph: (n: number) => string;
  item: (item: string) => string;
  row: (n: number, table?: number) => string;
}

/**
 * The part of a block's label under its heading, «párrafo 2», «apartado
 * k)» or «tabla · fila 3»; null for the heading itself or a block its
 * heading alone places.
 */
export function blockLabelPlace(
  label: BlockLabel,
  words: BlockLabelWords,
): string | null {
  if (label.item !== undefined) return words.item(label.item);
  if (label.row !== undefined) return words.row(label.row, label.table);
  return label.paragraph > 0 ? words.paragraph(label.paragraph) : null;
}

/**
 * Where an amendment acts, as «Mías» and the home page's draft task place
 * it (UXM-11): the label of the block its first change touches, in the
 * order of the text (firstTouchedBlockId), out of `labels`, the
 * blockLabels of the `base` it changes, built once for every amendment to
 * that text. Null when nothing places it.
 */
export function firstChangeLabel(
  ops: AmendmentOp[],
  base: Block[],
  labels: ReadonlyMap<string, BlockLabel>,
): BlockLabel | null {
  const id = firstTouchedBlockId(ops, base);
  return id === null ? null : (labels.get(id) ?? null);
}
