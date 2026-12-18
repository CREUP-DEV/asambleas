import { createHash } from "node:crypto";
import JSZip from "jszip";
import { beforeAll, describe, expect, it } from "vitest";
import type {
  Block,
  BlockCell,
  ConsolidatedBlock,
  FormatChange,
  ListMarker,
  Mark,
  Segment,
} from "../../../shared/types/content";
import { LIST_MARKERS } from "../../../shared/types/content";
import { CELL_FILL_NAMES } from "../../../shared/constants/cellFills";
import { loadFormulaEngine } from "../../../shared/utils/content/formula";
import {
  renderAnnotated,
  renderBlocks,
  type AnnotatedMode,
} from "../../../shared/utils/content/render";
import {
  CONTENT_STYLES,
  LinkRegistry,
  annotatedToPdf,
  blocksToPdf,
  linksToPdf,
} from "./content";
import { buildDocumentDocx } from "./docxWriter";

/**
 * The output of the three renderers (the screen's HTML, the PDF's pdfmake
 * nodes and the Word file's XML) over a fixed corpus, pinned by hash. A
 * refactor of a renderer (ARQ-14, ARQ-33, ARQ-35) must leave every hash as
 * it is: the files people download do not change. When a change of output
 * is meant, update the snapshot (`vitest run -u`) and bump
 * PACKAGE_RENDERER_VERSION (package/plan.ts) for the PDF and Word ones.
 * RENDER_GOLDEN_DUMP=<dir> writes each output to a file, to see what moved.
 */

// ---------------------------------------------------------------------------
// Corpus

class Rng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)]!;
  }
}

const WORDS = [
  "artículo",
  "la",
  "Asamblea",
  "de",
  "CREUP",
  "aprobará",
  "presupuesto",
  "<b>",
  "a&b",
  "«cita»",
  "x²",
  "café",
  "—",
  "https://creup.es/doc",
  "Mesa",
  "ﬁn",
];
const FORMULAS = [
  "x^2 + y_1",
  "\\frac{a}{b}",
  "\\sqrt{2}",
  "\\unknownmacro{x}",
];
const HREFS = ["https://creup.es", "mailto:a@b.es", "javascript:alert(1)"];

function sentence(rng: Rng, words: number): string {
  const parts: string[] = [];
  for (let i = 0; i < words; i += 1) parts.push(rng.pick(WORDS));
  let text = parts.join(" ");
  if (rng.chance(0.1)) text += "\nsegunda línea";
  return text;
}

function randomMarks(rng: Rng, text: string): Mark[] {
  const marks: Mark[] = [];
  if (text.length < 2) return marks;
  const count = rng.int(0, 4);
  for (let i = 0; i < count; i += 1) {
    const from = rng.int(0, text.length - 1);
    const to = rng.int(from + 1, text.length);
    const type = rng.pick(["bold", "italic", "underline", "strike", "link"]);
    marks.push(
      type === "link"
        ? { type, from, to, href: rng.pick(HREFS) }
        : { type: type as Mark["type"], from, to },
    );
  }
  return marks;
}

/** A paragraph with a formula inside a sentence, the formula marked. */
function withInlineFormula(rng: Rng, id: string): Block {
  const before = `${sentence(rng, 3)} `;
  const source = rng.pick(FORMULAS);
  const text = `${before}${source} ${sentence(rng, 2)}`;
  return {
    id,
    type: "paragraph",
    text,
    marks: [
      {
        type: "formula",
        from: before.length,
        to: before.length + source.length,
      },
      ...(rng.chance(0.5)
        ? [{ type: "bold" as const, from: 0, to: before.length - 1 }]
        : []),
    ],
  };
}

function randomTable(rng: Rng, prefix: string): Block[] {
  const table = `${prefix}-t`;
  const rows = rng.int(1, 4);
  const columns = rng.int(1, 8);
  const width = rng.chance(0.3) ? rng.int(30, 90) : undefined;
  const align = rng.chance(0.5)
    ? rng.pick(["center", "right"] as const)
    : undefined;
  const blocks: Block[] = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < columns; c += 1) {
      const cell: BlockCell = {
        table,
        row: `${table}-r${r}`,
        cell: `${table}-r${r}-c${c}`,
      };
      if (r === 0 && rng.chance(0.6)) cell.header = true;
      if (rng.chance(0.25)) cell.fill = rng.pick(CELL_FILL_NAMES);
      if (rng.chance(0.1)) cell.shade = true;
      if (rng.chance(0.15)) {
        cell.borders = {
          [rng.pick(["top", "right", "bottom", "left"] as const)]: rng.pick([
            "none",
            "thick",
          ] as const),
        };
      }
      if (rng.chance(0.1)) cell.borderColor = rng.pick(CELL_FILL_NAMES);
      if (width) {
        cell.tableWidth = width;
        if (align) cell.tableAlign = align;
      }
      const text = rng.chance(0.1) ? "" : sentence(rng, rng.int(1, 4));
      blocks.push({
        id: `${cell.cell}-b`,
        type: rng.chance(0.15) ? "list_item" : "paragraph",
        ...(rng.chance(0.15) ? { list: "ordered" as const } : {}),
        text,
        marks: randomMarks(rng, text),
        cell,
      });
    }
  }
  return blocks;
}

function randomDocument(seed: number): Block[] {
  const rng = new Rng(seed);
  const blocks: Block[] = [];
  const count = rng.int(4, 24);
  for (let i = 0; i < count; i += 1) {
    const id = `s${seed}-b${i}`;
    const roll = rng.next();
    if (roll < 0.15) {
      const text = sentence(rng, rng.int(1, 6));
      blocks.push({
        id,
        type: "heading",
        level: rng.int(1, 5),
        text,
        marks: randomMarks(rng, text),
        ...(rng.chance(0.1) ? { annex: true as const } : {}),
        ...(rng.chance(0.1) ? { pageBreak: true as const } : {}),
        ...(rng.chance(0.2) ? { align: "center" as const } : {}),
      });
    } else if (roll < 0.45) {
      const text = sentence(rng, rng.int(1, 9));
      const ordered = rng.chance(0.6);
      blocks.push({
        id,
        type: "list_item",
        list: ordered ? "ordered" : "bullet",
        level: rng.int(0, 8),
        ...(ordered && rng.chance(0.3)
          ? { marker: rng.pick(LIST_MARKERS) as ListMarker }
          : {}),
        ...(ordered && rng.chance(0.15) ? { start: rng.int(1, 30) } : {}),
        ...(rng.chance(0.1) ? { align: "right" as const } : {}),
        text,
        marks: randomMarks(rng, text),
      });
    } else if (roll < 0.52) {
      const text = sentence(rng, rng.int(2, 8));
      blocks.push({ id, type: "quote", text, marks: randomMarks(rng, text) });
    } else if (roll < 0.57) {
      blocks.push({ id, type: "formula", text: rng.pick(FORMULAS), marks: [] });
    } else if (roll < 0.6) {
      blocks.push({
        id,
        type: "image",
        text: "",
        marks: [],
        image: {
          asset: rng.chance(0.7) ? "img1" : "missing",
          width: 40,
          height: 20,
          alt: "Logo de CREUP",
        },
      });
    } else if (roll < 0.68) {
      blocks.push(withInlineFormula(rng, id));
    } else if (roll < 0.76) {
      blocks.push(...randomTable(rng, id));
    } else {
      const text = rng.chance(0.05) ? "" : sentence(rng, rng.int(1, 14));
      blocks.push({
        id,
        type: "paragraph",
        text,
        marks: randomMarks(rng, text),
        ...(rng.chance(0.1) ? { pageBreak: true as const } : {}),
        ...(rng.chance(0.1)
          ? { align: rng.pick(["center", "right"] as const) }
          : {}),
      });
    }
  }
  return blocks;
}

const FORMAT_CHANGES: FormatChange[][] = [
  [{ code: "bold_on" }],
  [{ code: "list_level", value: 2 }],
  [{ code: "align_center" }, { code: "page_break_on" }],
];

/** The document as amendments A1-A3 leave it, annotated. */
function annotate(blocks: Block[], seed: number): ConsolidatedBlock[] {
  const rng = new Rng(seed * 7 + 1);
  return blocks.map((block): ConsolidatedBlock => {
    const status = rng.chance(0.1)
      ? "inserted"
      : rng.chance(0.1)
        ? "deleted"
        : "kept";
    const source = status === "kept" ? null : rng.pick(["A1", "A2", "A3"]);
    const segments: Segment[] = [];
    let rest = block.text;
    while (rest.length > 0) {
      const cut = rest.length < 4 ? rest.length : rng.int(1, rest.length);
      const text = rest.slice(0, cut);
      rest = rest.slice(cut);
      if (status !== "kept") {
        segments.push({
          text,
          source,
          ...(status === "deleted" ? { removed: true } : {}),
        });
        continue;
      }
      const roll = rng.next();
      if (roll < 0.25) segments.push({ text, source: rng.pick(["A1", "A2"]) });
      else if (roll < 0.35) {
        segments.push({ text, source: "A3", format: rng.pick(FORMAT_CHANGES) });
      } else segments.push({ text, source: null });
      if (rng.chance(0.2)) {
        segments.push({ text: " suprimido ", source: "A2", removed: true });
      }
    }
    if (block.text === "") segments.push({ text: "", source: null });
    const { text: _text, ...shape } = block;
    return {
      ...shape,
      segments,
      status,
      source,
      ...(status === "kept" && rng.chance(0.1)
        ? { format: { source: "A1", changes: rng.pick(FORMAT_CHANGES) } }
        : {}),
      ...(rng.chance(0.05) ? { gapBefore: true } : {}),
    } as ConsolidatedBlock;
  });
}

const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);

/** A 2×1 PNG, for the image blocks that find their file. */
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP8z8Dwn4GBgYEBAA8EAgD2kQ7CAAAAAElFTkSuQmCC";
const IMAGES = { img1: { dataUrl: PNG, width: 40, height: 20 } };

// ---------------------------------------------------------------------------
// Outputs

const sha = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

const dumpDir = process.env.RENDER_GOLDEN_DUMP;

async function dump(name: string, text: string) {
  if (!dumpDir) return;
  const { mkdir, writeFile } = await import("node:fs/promises");
  await mkdir(dumpDir, { recursive: true });
  await writeFile(`${dumpDir}/${name}`, text);
}

async function pinned(name: string, text: string): Promise<string> {
  await dump(name, text);
  return sha(text);
}

const json = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) =>
    typeof v === "function" ? `fn:${String(v)}` : v,
  );

const codeOf = (id: string) => `E${id.slice(1)}`;
const formatLabel = (change: FormatChange) =>
  `${change.code}${change.value === undefined ? "" : `=${change.value}`}`;

async function docxParts(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files)
    .filter((name) => !name.startsWith("docProps/"))
    .sort();
  const parts: string[] = [];
  for (const name of names) {
    const file = zip.file(name);
    if (!file) continue;
    parts.push(`--- ${name}\n${await file.async("string")}`);
  }
  // docx names a hyperlink's relationship at random: number them in order.
  const ids = new Map<string, string>();
  return parts.join("\n").replace(/rId[A-Za-z0-9_-]{12,}/g, (id) => {
    if (!ids.has(id)) ids.set(id, `rIdLink${ids.size + 1}`);
    return ids.get(id)!;
  });
}

beforeAll(async () => {
  await loadFormulaEngine();
});

describe("renderer output over a fixed corpus", () => {
  it("is what it was (HTML, PDF nodes and Word XML)", async () => {
    const hashes: Record<string, string> = {};
    hashes.contentStyles = await pinned(
      "content-styles.json",
      json(CONTENT_STYLES),
    );
    for (const seed of SEEDS) {
      const blocks = randomDocument(seed);
      const annotated = annotate(blocks, seed);
      const html = renderBlocks(blocks);
      const excerpt = renderBlocks(blocks, { headings: false });
      const modes: AnnotatedMode[] = ["diff", "provenance", "clean"];
      const annotatedHtml = modes.map((mode) =>
        renderAnnotated(annotated, {
          mode,
          label: (id) => id,
          omitted: "omitido",
          diffLabels: {
            inserted: "Añadido:",
            removed: "Suprimido:",
            formatted: "Cambia el formato:",
            format: formatLabel,
          },
        }),
      );
      const links = new LinkRegistry();
      const notes = new Map([
        [blocks[1]?.id ?? "", "Pendiente de conciliar E3 y E5"],
      ]);
      const pdf = blocksToPdf(
        blocks,
        {
          links,
          outline: { parentId: "doc" },
          images: IMAGES,
          pageTags: new Set(),
          justify: seed % 2 === 0,
          tocId: seed % 3 === 0 ? "toc" : undefined,
        },
        notes,
      );
      const pdfAnnotated = annotatedToPdf(annotated, {
        links,
        images: IMAGES,
        codeOf,
        formatLabel,
        formatWords: { formatted: "Cambia el formato:", space: "espacio" },
      });
      const docx = await buildDocumentDocx({
        title: `Documento ${seed}`,
        assemblyLabel: "80.ª AGO",
        pageCount: "{page} de {total}",
        lead: [
          { text: "Aprobado por mayoría" },
          { text: "Pendiente", strong: true },
        ],
        blocks,
        notes,
        images: IMAGES,
      });
      hashes[`${seed}.html`] = await pinned(
        `${seed}.html`,
        html + "\n" + excerpt,
      );
      hashes[`${seed}.annotated.html`] = await pinned(
        `${seed}.annotated.html`,
        annotatedHtml.join("\n"),
      );
      hashes[`${seed}.pdf`] = await pinned(
        `${seed}.pdf.json`,
        json({ pdf, pdfAnnotated, links: linksToPdf(links) }),
      );
      hashes[`${seed}.docx`] = await pinned(
        `${seed}.docx.xml`,
        await docxParts(docx),
      );
    }
    expect(hashes).toMatchSnapshot();
  });

  it("is the same twice over (the pin does not hash anything random)", async () => {
    const blocks = randomDocument(3);
    const build = async () =>
      docxParts(
        await buildDocumentDocx({
          title: "Documento",
          assemblyLabel: "80.ª AGO",
          pageCount: "{page} de {total}",
          blocks,
          images: IMAGES,
        }),
      );
    expect(await build()).toBe(await build());
  });
});
