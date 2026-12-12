import type { AmendmentOp, Block } from "../../types/content";

/**
 * Where an amendment acts, out of the renderers (ARQ-33): the package's
 * amendment PDF (packagePdf.ts) asks for it, and any other view that names
 * the place can read the same rule. Pure: no renderer, no I/O.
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
