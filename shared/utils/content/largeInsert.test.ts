import { describe, expect, it } from "vitest";
import {
  AMENDMENT_MAX_OPS,
  DOCUMENT_MAX_BLOCKS,
} from "../../constants/content";
import type { AmendmentOp, Block } from "../../types/content";
import { amendmentOpsSchema } from "../schemas/content";
import { consolidate } from "./consolidate";
import { diffPassage } from "./diff";
import { validateOps } from "./ops";

/**
 * MOT-7: a partial amendment that adds an annex or a long table is one
 * insertion after one anchor (diffPassage groups the new blocks, and
 * validateOps refuses two insertions at the same anchor). The body's schema
 * capped an insertion at 200 blocks, so such an amendment answered a bare
 * 400 and the composer only said it could not save it.
 */

let counter = 0;
const newId = () => `new${String(counter++).padStart(5, "0")}`;

const paragraph = (id: string, text: string): Block => ({
  id,
  type: "paragraph",
  text,
  marks: [],
});

const heading = (id: string, level: number, text: string): Block => ({
  id,
  type: "heading",
  level,
  text,
  marks: [],
});

const article = (id: string, n: number): Block[] => [
  heading(`${id}h`, 3, `Artículo ${n}.`),
  paragraph(
    `${id}p`,
    `La Comisión Ejecutiva Ampliada velará por el cumplimiento de lo dispuesto en el apartado ${n} del presente Reglamento.`,
  ),
  {
    id: `${id}l1`,
    type: "list_item",
    list: "ordered",
    marker: "a)",
    text: "Convocar las sesiones ordinarias con quince días de antelación.",
    marks: [],
  },
  {
    id: `${id}l2`,
    type: "list_item",
    list: "ordered",
    marker: "a)",
    text: "Remitir la documentación a través de la Secretaría.",
    marks: [],
  },
];

/** A regulation shaped like the RRI: title, chapters, articles, a table. */
function regulation(): Block[] {
  const blocks: Block[] = [
    heading("title01", 1, "Reglamento de Régimen Interno"),
    paragraph(
      "approval",
      "Modificado parcialmente en la 80.ª Asamblea General Ordinaria el XX de xxxxxxxxx de 202x.",
    ),
  ];
  for (let chapter = 1; chapter <= 6; chapter++) {
    blocks.push(heading(`chap${chapter}`, 2, `Capítulo ${chapter}`));
    for (let n = 1; n <= 8; n++) {
      blocks.push(...article(`art${chapter}x${n}`, (chapter - 1) * 8 + n));
    }
  }
  for (let row = 0; row < 10; row++) {
    for (let col = 0; col < 3; col++) {
      blocks.push({
        id: `cuota${row}c${col}`,
        type: "paragraph",
        text: row === 0 ? ["Concepto", "Importe", "Plazo"][col]! : `${row}`,
        marks: [],
        cell: {
          table: "cuotas01",
          row: `cuotaRow${row}`,
          cell: `cuotaCell${row}c${col}`,
          ...(row === 0 ? { header: true } : {}),
        },
      });
    }
  }
  blocks.push(paragraph("final01", "Disposición final única."));
  return blocks;
}

/** A budget annex: its heading and a table of `rows` rows by six cells. */
function budgetAnnex(rows: number): Block[] {
  const blocks: Block[] = [
    { ...heading("annexNew", 1, "Anexo I. Presupuesto"), annex: true },
  ];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < 6; col++) {
      blocks.push({
        id: `annex${row}c${col}`,
        type: "paragraph",
        text: row === 0 ? `Columna ${col + 1}` : `${row * 100 + col} €`,
        marks: [],
        cell: {
          table: "annexTable",
          row: `annexRow${row}`,
          cell: `annexCell${row}c${col}`,
          ...(row === 0 ? { header: true } : {}),
        },
      });
    }
  }
  return blocks;
}

describe("an amendment that adds a long annex (MOT-7)", () => {
  it("is one insertion over 200 blocks that the body schema and validateOps accept", () => {
    const base = regulation();
    expect(base.length).toBeGreaterThan(200);
    const last = base.at(-1)!;
    const annex = budgetAnnex(50);
    // What the composer sends: the passage around the last block, edited.
    const ops = diffPassage([last], [last, ...annex], base.at(-2)!.id, newId);

    const inserts = ops.filter((op) => op.op === "insert");
    expect(inserts).toHaveLength(1);
    expect(inserts[0]!.blocks.length).toBe(301);

    const parsed = amendmentOpsSchema.parse(ops) as AmendmentOp[];
    expect(validateOps(base, parsed)).toEqual([]);

    const result = consolidate(base, [{ id: "annex", ops: parsed }]);
    expect(result.blocks).toHaveLength(base.length + 301);
    expect(result.blocks.at(-301)!.text).toBe("Anexo I. Presupuesto");
  });

  it("still refuses an insertion longer than a whole document", () => {
    const blocks = Array.from({ length: DOCUMENT_MAX_BLOCKS + 1 }, (_, i) =>
      paragraph(`long${i}`, "x"),
    );
    expect(
      amendmentOpsSchema.safeParse([
        { op: "insert", afterBlockId: null, blocks },
      ]).success,
    ).toBe(false);
  });

  it("names what the schema refuses, so the composer says it before sending", () => {
    const base = regulation();
    const tooMuchText: AmendmentOp[] = [
      {
        op: "insert",
        afterBlockId: "title01",
        blocks: Array.from({ length: DOCUMENT_MAX_BLOCKS }, (_, i) =>
          paragraph(`first${i}`, "x"),
        ),
      },
      {
        op: "insert",
        afterBlockId: "final01",
        blocks: [paragraph("second01", "y")],
      },
    ];
    expect(validateOps(base, tooMuchText).map((e) => e.reason)).toEqual([
      "ops_too_large",
    ]);

    const tooMany: AmendmentOp[] = Array.from(
      { length: AMENDMENT_MAX_OPS + 1 },
      (_, i) => ({
        op: "replace" as const,
        blockId: "final01",
        from: 0,
        to: 0,
        text: `${i}`,
        baseText: "",
      }),
    );
    expect(validateOps(base, tooMany).map((e) => e.reason)).toContain(
      "ops_too_large",
    );
    expect(validateOps(base, tooMany.slice(0, 1))).toEqual([]);
  });
});
