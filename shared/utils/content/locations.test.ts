import { describe, expect, it } from "vitest";

import type { Block } from "../../types/content";
import {
  BLOCK_LABELS_BY_KIND_FROM,
  blockLabels,
  blockLabelsByKind,
  blockLabelText,
  firstChangeLabel,
  labelHeading,
} from "./locations";

describe("labelHeading", () => {
  it("keeps a heading of 80 characters or fewer as it is", () => {
    expect(labelHeading("  3.  Devolución \n")).toBe("3. Devolución");
    expect(labelHeading("a".repeat(80))).toBe("a".repeat(80));
    expect(labelHeading("   ")).toBeNull();
  });

  it("cuts a long heading at a word boundary and closes it with «…»", () => {
    const text =
      "El Espacio Europeo de Educación y la movilidad para todas la comunidad universitaria y su entorno";
    const label = labelHeading(text);
    expect(label).toBe(
      "El Espacio Europeo de Educación y la movilidad para todas la comunidad…",
    );
    expect(label!.length).toBeLessThanOrEqual(81);
  });

  it("keeps the last word when the limit falls just before a space", () => {
    const head = `${"a".repeat(70)} comunidad`;
    const text = `${head} universitaria`;
    expect(head).toHaveLength(80);
    expect(text[80]).toBe(" ");
    expect(labelHeading(text)).toBe(`${head}…`);
  });

  it("cuts at the limit when no space falls in the second half", () => {
    expect(labelHeading("x".repeat(100))).toBe(`${"x".repeat(80)}…`);
  });
});

describe("blockLabels", () => {
  it("labels paragraphs with the shortened heading above them", () => {
    const long = `Título ${"largo ".repeat(20)}final`;
    const blocks = [
      { id: "h", type: "heading", text: long },
      { id: "p", type: "paragraph", text: "Texto." },
    ] as Block[];
    const labels = blockLabels(blocks);
    expect(labels.get("p")?.paragraph).toBe(1);
    expect(labels.get("p")?.heading).toMatch(/^Título largo .*largo…$/);
    expect(labels.get("h")?.heading).toBe(labels.get("p")?.heading);
  });

  // Article 15: a paragraph, items 1 and 2 (with a) and b) under 2, and a
  // bullet under b)), an image, a paragraph, then a two-row table.
  const cell = (table: string, row: string, id: string) => ({
    table,
    row,
    cell: id,
  });
  const article = [
    { id: "h", type: "heading", text: "Artículo 15" },
    { id: "p1", type: "paragraph", text: "Intro." },
    { id: "i1", type: "list_item", list: "ordered", text: "Uno." },
    { id: "i2", type: "list_item", list: "ordered", text: "Dos." },
    {
      id: "a",
      type: "list_item",
      list: "ordered",
      marker: "a)",
      level: 1,
      text: "Letra a.",
    },
    {
      id: "b",
      type: "list_item",
      list: "ordered",
      marker: "a)",
      level: 1,
      text: "Letra b.",
    },
    { id: "dot", type: "list_item", list: "bullet", level: 2, text: "Viñeta." },
    { id: "img", type: "image", text: "" },
    { id: "p2", type: "paragraph", text: "Cierre." },
    { id: "free", type: "list_item", list: "bullet", text: "Suelta." },
    {
      id: "c11",
      type: "paragraph",
      text: "Cabecera",
      cell: cell("t", "r1", "c11"),
    },
    { id: "c12", type: "paragraph", text: "", cell: cell("t", "r1", "c12") },
    { id: "c21", type: "paragraph", text: "", cell: cell("t", "r2", "c21") },
  ] as Block[];

  it("counts every block that is not a heading without byKind", () => {
    const labels = blockLabels(article);
    expect(labels.get("i2")).toEqual({ heading: "Artículo 15", paragraph: 3 });
    expect(labels.get("c21")).toEqual({
      heading: "Artículo 15",
      paragraph: 12,
    });
  });

  it("labels items, cells and paragraphs by kind with byKind", () => {
    const labels = blockLabels(article, { byKind: true });
    const heading = "Artículo 15";
    expect(labels.get("h")).toEqual({ heading, paragraph: 0 });
    expect(labels.get("p1")).toEqual({ heading, paragraph: 1 });
    expect(labels.get("i1")).toEqual({ heading, paragraph: 0, item: "1" });
    expect(labels.get("i2")).toEqual({ heading, paragraph: 0, item: "2" });
    expect(labels.get("a")).toEqual({ heading, paragraph: 0, item: "2.a)" });
    expect(labels.get("b")).toEqual({ heading, paragraph: 0, item: "2.b)" });
    // A bullet lies in the numbered item above it.
    expect(labels.get("dot")).toEqual({ heading, paragraph: 0, item: "2.b)" });
    // An image takes no number; the paragraphs after it go on from 1.
    expect(labels.get("img")).toEqual({ heading, paragraph: 0 });
    expect(labels.get("p2")).toEqual({ heading, paragraph: 2 });
    // A bullet with no numbered item above counts as a paragraph.
    expect(labels.get("free")).toEqual({ heading, paragraph: 3 });
    // Cells, blank ones too, take their row; one table needs no number.
    expect(labels.get("c11")).toEqual({ heading, paragraph: 0, row: 1 });
    expect(labels.get("c12")).toEqual({ heading, paragraph: 0, row: 1 });
    expect(labels.get("c21")).toEqual({ heading, paragraph: 0, row: 2 });
  });

  it("numbers the tables under a heading that has several", () => {
    const blocks = [
      { id: "h", type: "heading", text: "Presupuesto" },
      { id: "x", type: "paragraph", text: "", cell: cell("t1", "r1", "x") },
      { id: "y", type: "paragraph", text: "", cell: cell("t2", "r1", "y") },
      { id: "z", type: "paragraph", text: "", cell: cell("t2", "r2", "z") },
      { id: "h2", type: "heading", text: "Anexo" },
      { id: "w", type: "paragraph", text: "", cell: cell("t3", "r1", "w") },
    ] as Block[];
    const labels = blockLabels(blocks, { byKind: true });
    expect(labels.get("x")).toMatchObject({ row: 1, table: 1 });
    expect(labels.get("z")).toMatchObject({ row: 2, table: 2 });
    expect(labels.get("w")).toEqual({ heading: "Anexo", paragraph: 0, row: 1 });
  });

  it("drops the final dot of an item and keeps nested numbers", () => {
    const blocks = [
      { id: "i", type: "list_item", list: "ordered", text: "Uno." },
      { id: "j", type: "list_item", list: "ordered", level: 1, text: "Sub." },
      {
        id: "k",
        type: "list_item",
        list: "ordered",
        marker: "a)",
        start: 11,
        text: "Ka.",
      },
    ] as Block[];
    const labels = blockLabels(blocks, { byKind: true });
    expect(labels.get("i")?.item).toBe("1");
    expect(labels.get("j")?.item).toBe("1.1");
    expect(labels.get("k")?.item).toBe("k)");
    expect(labels.get("k")?.heading).toBeNull();
  });
});

describe("blockLabelsByKind", () => {
  it("labels by kind from BLOCK_LABELS_BY_KIND_FROM on", () => {
    expect(blockLabelsByKind(BLOCK_LABELS_BY_KIND_FROM)).toBe(true);
    expect(blockLabelsByKind("2027-04-25")).toBe(true);
    // The 80.ª AGO, closed, keeps its labels.
    expect(blockLabelsByKind("2026-11-16")).toBe(false);
    expect(blockLabelsByKind(null)).toBe(false);
    expect(blockLabelsByKind("not a date")).toBe(false);
  });
});

describe("blockLabelText", () => {
  const words = {
    paragraph: (n: number) => `párrafo ${n}`,
    item: (item: string) => `apartado ${item}`,
    row: (n: number, table?: number) =>
      table === undefined ? `tabla · fila ${n}` : `tabla ${table} · fila ${n}`,
  };

  it("writes the heading and the place under it", () => {
    expect(blockLabelText({ heading: "Art. 1", paragraph: 2 }, words)).toBe(
      "Art. 1 · párrafo 2",
    );
    expect(
      blockLabelText({ heading: "Art. 1", paragraph: 0, item: "k)" }, words),
    ).toBe("Art. 1 · apartado k)");
    expect(
      blockLabelText({ heading: null, paragraph: 0, row: 3, table: 2 }, words),
    ).toBe("tabla 2 · fila 3");
    expect(blockLabelText({ heading: "Art. 1", paragraph: 0 }, words)).toBe(
      "Art. 1",
    );
    expect(blockLabelText({ heading: null, paragraph: 0 }, words)).toBeNull();
    expect(blockLabelText(undefined, words)).toBeNull();
  });
});

describe("firstChangeLabel", () => {
  const base = [
    { id: "h", type: "heading", level: 2, text: "3. Devolución" },
    { id: "p1", type: "paragraph", text: "Uno" },
    { id: "p2", type: "paragraph", text: "Dos" },
    { id: "p3", type: "paragraph", text: "Tres" },
  ] as Block[];
  const labels = blockLabels(base, { byKind: true });

  it("places an amendment by the first block it changes, in the order of the text", () => {
    expect(
      firstChangeLabel(
        [
          { op: "delete", blockIds: ["p3"] },
          {
            op: "replace",
            blockId: "p2",
            block: { id: "p2", type: "paragraph", text: "Otro" },
          },
        ] as never,
        base,
        labels,
      ),
    ).toEqual({ heading: "3. Devolución", paragraph: 2 });
  });

  it("is null when nothing places it", () => {
    expect(
      firstChangeLabel(
        [{ op: "delete", blockIds: ["gone"] }] as never,
        base,
        labels,
      ),
    ).toBeNull();
    expect(firstChangeLabel([], base, labels)).toBeNull();
  });
});
