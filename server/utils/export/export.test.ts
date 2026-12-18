import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  Content,
  ContentText,
  TDocumentDefinitions,
} from "pdfmake/interfaces";
import { create as createFont } from "fontkit";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import type { AmendmentOp, Block } from "../../../shared/types/content";
import { FORMAT_CHANGE_CODES } from "../../../shared/types/content";
import { EXPORT_LOCALES } from "../../../shared/constants/export";
import { consolidate } from "../../../shared/utils/content/consolidate";
import {
  BRAND_FILES,
  BRAND_RED,
  bandLabelKey,
  type ExportBrand,
} from "./brand";
import {
  CELL_FILLS,
  CELL_FILL_NAMES,
  CELL_FILL_TEXT,
} from "../../../shared/constants/cellFills";
import {
  LINK_BLUE,
  LinkRegistry,
  annotatedToPdf,
  blocksToPdf,
  pdfImageKey,
} from "./content";
import {
  createFormatLabeller,
  formatNoteWords,
  createTranslator,
  formatExportDateTime,
  interpolate,
} from "./labels";
import {
  amendmentCodes,
  annexDisplayCode,
  approvalOrder,
  buildAgendaTree,
  buildAnnexRows,
  consolidationInput,
  type AnnexAmendment,
} from "./mapping";
import {
  buildDocumentPdf,
  finalVoteText,
  type DocumentExportData,
  type ExportAssembly,
  type ExportDocumentMeta,
} from "./pdfBuilder";
import {
  PDF_FONT_FILES,
  pdfmake,
  registerPdfFonts,
  type PdfFontFile,
} from "./pdfmake";
import {
  PDF_RENDER_LIMITS,
  PdfRenderLimitError,
  renderPdf,
  renderPdfBatch,
  splitBatch,
  unansweredRenderError,
  withRenderSlot,
} from "./pdfRender";
import { RENDER_TEST_LIMITS, renderTestTimeout } from "../../testing/pdfRender";
import { serializePdfDefinition, withPdfFontFallbacks } from "./pdfSerial";
import { PDF_OUTLINE_KEY } from "./brandOutline";
import {
  ACTA_CLOSING_FORMULA,
  SIGNED_CLOSING_FORMULA,
} from "../../../shared/utils/agreementsRecord";
import { loadAllExportLabels } from "../../testing/labels";

await loadAllExportLabels();

const FONTS_DIR = resolve(__dirname, "../../assets/fonts");
const ASSETS_DIR = resolve(__dirname, "../../assets");

/** The letterhead files the export worker reads. */
const brand: ExportBrand = {
  creupLogoPng: readFileSync(resolve(ASSETS_DIR, BRAND_FILES.creupLogo)),
  esuLogoPng: readFileSync(resolve(ASSETS_DIR, BRAND_FILES.esuLogo)),
  labelFont: createFont(readFileSync(resolve(FONTS_DIR, "Raleway-Bold.woff"))),
};

beforeAll(() => {
  const files = Object.fromEntries(
    PDF_FONT_FILES.map((name) => [
      name,
      readFileSync(resolve(FONTS_DIR, name)),
    ]),
  ) as Record<PdfFontFile, Buffer>;
  registerPdfFonts(files);
});

async function render(
  definition: TDocumentDefinitions,
): Promise<{ pdf: string; pages: number }> {
  // Every definition rendered here must also cross into the render process
  // (pdfRender.ts): serializing throws on anything JSON would drop.
  expect(() => serializePdfDefinition(definition)).not.toThrow();
  const buffer = await pdfmake.createPdf(definition).getBuffer();
  const pdf = buffer.toString("latin1");
  return { pdf, pages: (pdf.match(/\/Type \/Page\b(?!s)/g) ?? []).length };
}

// Fixtures ------------------------------------------------------------------

const p = (id: string, text: string, marks: Block["marks"] = []): Block => ({
  id,
  type: "paragraph",
  text,
  marks,
});

const li = (
  id: string,
  text: string,
  level: number,
  list: "bullet" | "ordered",
): Block => ({ id, type: "list_item", level, list, text, marks: [] });

/** A list item as the PDF lays it out: a paragraph with its marker first. */
type PdfListItem = ContentText & { counter?: number; leadingIndent?: number };

/** The list items among a text's nodes, in order. */
function listItems(nodes: unknown[]): PdfListItem[] {
  return nodes.filter(
    (node) => (node as ContentText | null)?.style === "listItem",
  ) as PdfListItem[];
}

/** What an item's marker reads: the first piece of its text. */
function markerText(item: PdfListItem): string {
  return ((item.text as ContentText[])[0]!.text as string).trim();
}

const base: Block[] = [
  {
    id: "h1",
    type: "heading",
    level: 1,
    text: "Artículo 1. Objeto",
    marks: [],
  },
  p(
    "b1",
    "El alumnado deberá reintegrar la ayuda cuando no supere el 50 % de los créditos.",
    [
      { type: "bold", from: 0, to: 11 },
      { type: "italic", from: 3, to: 20 },
      { type: "link", from: 21, to: 29, href: "https://creup.es/becas" },
    ],
  ),
  {
    id: "h2",
    type: "heading",
    level: 2,
    text: "Artículo 2. Procedimiento",
    marks: [],
  },
  li("l1", "Primera fase", 0, "ordered"),
  li("l2", "Subfase con detalle", 1, "bullet"),
  li("l3", "Segunda fase", 0, "ordered"),
  li("l4", "Tercera fase", 0, "ordered"),
  {
    id: "q1",
    type: "quote",
    level: undefined,
    text: "Cita literal del reglamento.",
    marks: [{ type: "underline", from: 0, to: 4 }],
  },
  p("b2", "Disposición final.", [{ type: "strike", from: 0, to: 11 }]),
];

const percent = base[1]!.text.indexOf("50 %");
const opsA: AmendmentOp[] = [
  {
    op: "replace",
    blockId: "b1",
    from: percent,
    to: percent + 4,
    text: "40 %",
    baseText: "50 %",
  },
];
const opsB: AmendmentOp[] = [{ op: "delete", blockIds: ["l3"] }];
const opsC: AmendmentOp[] = [
  {
    op: "insert",
    afterBlockId: "b2",
    blocks: [p("n1", "Disposición adicional nueva.")],
  },
];
const opsConflict: AmendmentOp[] = [
  {
    op: "replace",
    blockId: "b1",
    from: percent,
    to: percent + 4,
    text: "30 %",
    baseText: "50 %",
  },
];

function amendment(
  overrides: Partial<AnnexAmendment> & Pick<AnnexAmendment, "id">,
): AnnexAmendment {
  return {
    number: null,
    code: null,
    kind: "partial",
    status: "submitted",
    admission: "admitted",
    late: false,
    approvalMethod: null,
    decidedAt: null,
    positionKey: 0,
    authors: [],
    sourceIds: [],
    derivedIds: [],
    vote: null,
    ...overrides,
  };
}

const amendments: AnnexAmendment[] = [
  amendment({
    id: "a1",
    number: 1,
    code: "CEUM 1",
    status: "approved",
    approvalMethod: "vote",
    decidedAt: new Date("2026-11-21T10:00:00Z"),
    authors: ["CEUM"],
    vote: {
      inFavor: 30,
      against: 4,
      abstentions: 2,
      blank: 0,
      method: "show_of_hands",
    },
  }),
  amendment({
    id: "a2",
    number: 2,
    code: "CEUCO 1",
    status: "approved",
    approvalMethod: "proponent",
    decidedAt: new Date("2026-11-21T09:00:00Z"),
    authors: ["CEUCO"],
  }),
  amendment({
    id: "a3",
    number: 3,
    code: "DA 1",
    status: "transacted",
    authors: ["DA", "CEUM"],
    derivedIds: ["t1"],
  }),
  amendment({
    id: "t1",
    number: 5,
    code: "T1",
    kind: "transactional",
    status: "approved",
    approvalMethod: "assent",
    decidedAt: new Date("2026-11-21T11:00:00Z"),
    sourceIds: ["a3", "hidden"],
    authors: ["DA"],
  }),
  amendment({
    id: "a4",
    number: 4,
    code: "CEUM 2",
    status: "approved",
    approvalMethod: "vote",
    decidedAt: new Date("2026-11-21T12:00:00Z"),
    authors: ["CEUM"],
  }),
  amendment({ id: "draft", status: "draft", authors: ["CEUM"] }),
  amendment({
    id: "hidden",
    number: 6,
    code: "X 1",
    status: "submitted",
    late: true,
    admission: "pending",
  }),
];

const opsById: Record<string, AmendmentOp[]> = {
  a1: opsA,
  a2: opsB,
  t1: opsC,
  a4: opsConflict,
};

const assembly: ExportAssembly = {
  label: "80.ª AGO",
  number: 80,
  type: "AGO",
  startDate: new Date("2026-11-20T09:00:00Z"),
  endDate: new Date("2026-11-22T14:00:00Z"),
  location: "Universidad de Murcia",
};

const meta: ExportDocumentMeta = {
  title: "Resolución sobre becas",
  reference: "RES 012/2026",
  kind: "resolution",
  format: "structured",
  fileName: null,
  finalVote: {
    inFavor: 40,
    against: 2,
    abstentions: 1,
    blank: 0,
    invalid: 0,
    majority: "two_thirds",
    result: "approved",
    method: "show_of_hands",
    unanimous: false,
    rejectionBase: null,
    recordedAt: new Date("2026-11-22T12:00:00Z"),
  },
};

// Mapping -------------------------------------------------------------------

describe("buildAgendaTree", () => {
  it("numbers items hierarchically and lists documents in agenda order", () => {
    const tree = buildAgendaTree(
      [
        {
          id: "r2",
          parentId: null,
          title: "Ruegos",
          description: null,
          order: 2,
        },
        {
          id: "r1",
          parentId: null,
          title: "Resoluciones",
          description: "Debate",
          order: 1,
        },
        {
          id: "c2",
          parentId: "r1",
          title: "Segunda",
          description: null,
          order: 1,
        },
        {
          id: "c1",
          parentId: "r1",
          title: "Primera",
          description: null,
          order: 0,
        },
        {
          id: "g1",
          parentId: "c2",
          title: "Nieta",
          description: null,
          order: 0,
        },
        {
          id: "orphan",
          parentId: "missing",
          title: "Huérfano",
          description: null,
          order: 5,
        },
      ],
      [
        {
          id: "d3",
          agendaItemId: "r2",
          title: "D3",
          reference: null,
          kind: "other",
        },
        {
          id: "d1",
          agendaItemId: "c2",
          title: "D1",
          reference: "RES 001/2026",
          kind: "resolution",
        },
        {
          id: "d2",
          agendaItemId: "g1",
          title: "D2",
          reference: null,
          kind: "report",
        },
      ],
    );
    expect(tree.nodes.map((node) => `${node.numbering} ${node.title}`)).toEqual(
      ["1 Resoluciones", "2 Ruegos", "3 Huérfano"],
    );
    expect(tree.nodes[0]!.children.map((node) => node.numbering)).toEqual([
      "1.1",
      "1.2",
    ]);
    expect(tree.numbering.get("g1")).toBe("1.2.1");
    expect(tree.documentOrder).toEqual(["d1", "d2", "d3"]);
  });

  it("numbers an item whose document was withdrawn after publication and marks it (DOC-6)", () => {
    const tree = buildAgendaTree([
      { id: "r", parentId: null, title: "R", description: null, order: 0 },
      {
        id: "gone",
        parentId: "r",
        title: "Retirada",
        description: null,
        order: 0,
        withdrawn: true,
      },
      { id: "kept", parentId: "r", title: "K", description: null, order: 1 },
    ]);
    const [root] = tree.nodes;
    expect(root?.children.map((node) => node.numbering)).toEqual([
      "1.1",
      "1.2",
    ]);
    expect(root?.children[0]).toMatchObject({ withdrawn: true });
    expect(root?.children[1]).not.toHaveProperty("withdrawn");
  });

  it("places items caught in a parent cycle once, as roots", () => {
    const tree = buildAgendaTree([
      { id: "a", parentId: "b", title: "A", description: null, order: 0 },
      { id: "b", parentId: "a", title: "B", description: null, order: 1 },
      { id: "c", parentId: null, title: "C", description: null, order: 0 },
    ]);
    // The same tree every screen builds: each item of the cycle is a root.
    expect(tree.nodes.map((node) => node.numbering)).toEqual(["1", "2", "3"]);
    expect(tree.numbering.get("a")).toBe("1");
    expect(tree.numbering.get("c")).toBe("2");
    expect(tree.numbering.get("b")).toBe("3");
  });

  it("gives no number to an unlisted item and never shifts its siblings", () => {
    const row = (id: string, parentId: string | null, order: number) => ({
      id,
      parentId,
      title: id,
      description: null,
      order,
    });
    const tree = buildAgendaTree([
      row("r", null, 0),
      { ...row("draft", "r", 0), unlisted: true },
      row("published", "r", 1),
      row("s", null, 1),
    ]);
    expect(tree.numbering.get("draft")).toBeNull();
    expect(tree.numbering.get("published")).toBe("1.1");
    expect(tree.numbering.get("s")).toBe("2");
    expect(tree.nodes[0]!.children.map((node) => node.numbering)).toEqual([
      null,
      "1.1",
    ]);
  });

  it("never carries the title of an item marked as hidden", () => {
    const tree = buildAgendaTree([
      {
        id: "a",
        parentId: null,
        title: "Borrador ajeno",
        description: null,
        order: 0,
        titleHidden: true,
      },
      { id: "b", parentId: "a", title: "B", description: null, order: 0 },
    ]);
    expect(tree.nodes[0]).toMatchObject({ title: "", titleHidden: true });
    expect(tree.nodes[0]!.children[0]).toMatchObject({ title: "B" });
    expect(tree.nodes[0]!.children[0]).not.toHaveProperty("titleHidden");
  });
});

describe("annex", () => {
  const ordered = approvalOrder(amendments).map((entry) => entry.id);
  const result = consolidate(
    base,
    ordered.map((id) => ({ id, ops: opsById[id] ?? [] })),
  );

  it("consolidates approved amendments in decision order and reports conflicts", () => {
    expect(ordered).toEqual(["a2", "a1", "t1", "a4"]);
    expect(result.applied).toEqual(["a2", "a1", "t1"]);
    expect(result.conflicts).toEqual([
      { amendmentId: "a4", conflictsWith: ["a1"] },
    ]);
  });

  it("lists visible amendments past draft in text order, without leaking hidden codes", () => {
    const visible = new Set(["a1", "a2", "a3", "t1", "a4", "draft"]);
    const rows = buildAnnexRows({
      amendments,
      visibleIds: visible,
      conflicts: result.conflicts,
    });
    expect(rows.map((row) => row.displayCode)).toEqual([
      "1 · CEUM 1",
      "2 · CEUCO 1",
      "3 · DA 1",
      "4 · CEUM 2",
      "5 · T1",
    ]);
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
    expect(byId.a3!.transactedInto).toEqual(["T1"]);
    expect(byId.t1!.sourceCodes).toEqual(["DA 1"]);
    expect(byId.a4!.conflict).toEqual(["CEUM 1"]);
    expect(byId.a1!.conflict).toBeNull();
  });

  it("lists the annex in text order, and by answer once the answers are public", () => {
    const list = [
      amendment({ id: "r", number: 1, positionKey: 1, answer: "reject" }),
      amendment({ id: "n", number: 2, positionKey: 0, answer: null }),
      amendment({ id: "a", number: 3, positionKey: 5, answer: "accept" }),
      amendment({ id: "x", number: 4, positionKey: 2, answer: "transact" }),
      amendment({ id: "t", number: 5, positionKey: 9, kind: "transactional" }),
    ];
    const visibleIds = new Set(list.map((entry) => entry.id));
    const order = (byAnswer: boolean) =>
      buildAnnexRows({
        amendments: list,
        visibleIds,
        conflicts: [],
        byAnswer,
      }).map((row) => row.id);
    expect(order(false)).toEqual(["n", "r", "x", "a", "t"]);
    // Accepted, transactions, rejected, the rest; a transactional the main
    // presenter did not accept goes with the rest (no parties in the annex).
    expect(order(true)).toEqual(["a", "x", "r", "n", "t"]);
  });

  it("leaves approved amendments without operations out of consolidation", () => {
    const input = consolidationInput([
      { ...amendments[0]!, ops: opsA },
      {
        ...amendment({
          id: "ret",
          kind: "partial",
          status: "approved",
          decidedAt: new Date("2026-11-21T08:00:00Z"),
        }),
        ops: [],
      },
      { ...amendments[2]!, ops: opsB },
    ]);
    expect(input).toEqual([{ id: "a1", ops: opsA }]);
    expect(consolidate(base, input).conflicts).toEqual([]);
  });

  it("formats codes", () => {
    expect(annexDisplayCode({ number: 7, code: null })).toBe("7");
    expect(annexDisplayCode({ number: null, code: null })).toBe("?");
    expect(amendmentCodes(amendments).a1).toBe("CEUM 1");
  });
});

// Content -------------------------------------------------------------------

describe("blocksToPdf", () => {
  it("nests lists, keeps marks and numbers links", () => {
    const links = new LinkRegistry();
    const nodes = blocksToPdf(base, { links });
    const paragraph = nodes[1] as ContentText;
    const pieces = paragraph.text as ContentText[];
    expect(pieces[0]).toMatchObject({ text: "El ", bold: true });
    expect(pieces[1]).toMatchObject({
      text: "alumnado",
      bold: true,
      italics: true,
    });
    expect(pieces.some((piece) => piece.sup && piece.text === "[1]")).toBe(
      true,
    );
    expect(links.entries).toEqual(["https://creup.es/becas"]);

    // Each item a paragraph: its marker and first line stand in, deeper by
    // level, as CREUP's Word documents write lists.
    const items = listItems(nodes);
    expect(items.map(markerText)).toEqual(["1.", "◦", "2.", "3."]);
    expect(items[1]!.leadingIndent).toBeGreaterThan(items[0]!.leadingIndent!);
    expect(items[3]!.counter).toBe(3);
    // The list's last item keeps a paragraph's room after it.
    expect(items[3]!.margin).toEqual([0, 0, 0, 12]);
  });

  it("never turns unsafe links into references", () => {
    const links = new LinkRegistry();
    blocksToPdf(
      [
        p("x", "click", [
          { type: "link", from: 0, to: 5, href: "javascript:alert(1)" },
        ]),
      ],
      {
        links,
      },
    );
    expect(links.entries).toEqual([]);
  });
});

describe("justified text", () => {
  const blocks: Block[] = [
    p("a", "Un párrafo."),
    { ...p("b", "Centrado."), align: "center" },
    {
      id: "c",
      type: "list_item",
      list: "bullet",
      level: 0,
      text: "Un elemento.",
      marks: [],
    },
    { ...p("t1", "Celda"), cell: { table: "t", row: "r1", cell: "c1" } },
  ];

  it("justifies running text without an alignment of its own", () => {
    const nodes = blocksToPdf(blocks, {
      links: new LinkRegistry(),
      justify: true,
    });
    expect((nodes[0] as ContentText).alignment).toBe("justify");
    // Aligned on purpose: kept.
    expect((nodes[1] as ContentText).alignment).toBe("center");
    expect(listItems(nodes)[0]!.alignment).toBe("justify");
    // A table's cells, too narrow for it, are never justified.
    expect(JSON.stringify(nodes[3])).not.toContain("justify");
  });

  it("aligns it to the left when the reader turned it off", () => {
    const nodes = blocksToPdf(blocks, {
      links: new LinkRegistry(),
      justify: false,
    });
    expect((nodes[0] as ContentText).alignment).toBeUndefined();
    expect(JSON.stringify(nodes)).not.toContain("justify");
  });
});

describe("acta de acuerdos", () => {
  const recordMeta: ExportDocumentMeta = {
    ...meta,
    kind: "minutes",
    generated: "agreements_record",
    finalVote: null,
  };
  const closing: Block[] = [
    p("ar-opening", "Por medio de la presente..."),
    p(
      "ar-closing",
      "Para que conste a los efectos oportunos, a fecha de la firma digital.",
    ),
    // Versions written before 2026-11-23 kept the space as empty paragraphs.
    p("ar-signature-1", ""),
    p("ar-signature-2", ""),
    { ...p("ar-signer", "Nombre Apellido"), align: "center" },
    {
      ...p("ar-signer-office", "Secretaría Ejecutiva de la ..."),
      align: "center",
    },
  ];
  const build = (signature?: DocumentExportData["signature"]) =>
    buildDocumentPdf(
      {
        assembly,
        document: recordMeta,
        body: { variant: "clean", source: "base", blocks: closing },
        generatedAt: new Date("2026-11-23T10:00:00Z"),
        signature,
      },
      "es",
    );
  const closingStack = (definition: ReturnType<typeof build>) =>
    (definition.content as Content[]).find(
      (node) =>
        typeof node === "object" &&
        node !== null &&
        "unbreakable" in node &&
        node.unbreakable === true,
    ) as { stack: Content[] } | undefined;

  it("keeps the closing, the signature, the name and the office together", () => {
    const stack = closingStack(build());
    expect(stack).toBeDefined();
    const text = JSON.stringify(stack);
    expect(text).toContain("a fecha de la firma digital");
    expect(text).toContain("Nombre Apellido");
    expect(text).toContain("Secretaría Ejecutiva");
    // The empty paragraphs are gone; a blank space stands for the signature.
    expect(stack!.stack).toHaveLength(4);
    expect(stack!.stack[1]).toMatchObject({ canvas: [] });
  });

  it("draws the signature above the name when there is one", () => {
    const signature = {
      dataUrl: "data:image/png;base64,AAAA",
      width: 400,
      height: 160,
    };
    const definition = build(signature);
    const stack = closingStack(definition)!;
    expect(stack.stack[1]).toMatchObject({ image: "record-signature" });
    expect(definition.images?.["record-signature"]).toBe(signature.dataUrl);
  });

  it("draws the name and office in the signature's box, without the room", () => {
    const cell = {
      table: "ar-signature-box",
      row: "ar-signature-row",
      cell: "ar-signature-cell",
      borders: { top: "thick", right: "none", bottom: "none", left: "none" },
      tableWidth: 50,
      tableAlign: "center",
    } as const;
    const definition = buildDocumentPdf(
      {
        assembly,
        document: recordMeta,
        body: {
          variant: "clean",
          source: "base",
          blocks: [
            p("ar-closing", "Para que conste a los efectos oportunos."),
            p("ar-room-1", ""),
            p("ar-room-2", ""),
            { ...p("ar-signer", "Nombre Apellido"), align: "center", cell },
            {
              ...p("ar-signer-office", "Secretaría Ejecutiva de la ..."),
              align: "center",
              cell,
            },
          ],
        },
        generatedAt: new Date("2026-11-24T10:00:00Z"),
      },
      "es",
    );
    const stack = closingStack(definition)!;
    // The formula, the signature's room and the box: no blank lines.
    expect(stack.stack).toHaveLength(3);
    expect(stack.stack[1]).toMatchObject({ canvas: [] });
    const box = stack.stack[2] as {
      table: { body: { border?: boolean[] }[][] };
    };
    expect(box.table.body[0]![0]!.border).toEqual([false, true, false, false]);
    expect(JSON.stringify(box)).toContain("Secretaría Ejecutiva");
  });
});

describe("an approved acta prepared to be signed", () => {
  const actaMeta: ExportDocumentMeta = { ...meta, kind: "minutes" };
  const text: Block[] = [
    p("a1", "Se abre la sesión."),
    p("a2", "Se levanta la sesión."),
  ];
  const build = (
    extra: Pick<DocumentExportData, "signature" | "signingClosing">,
  ) =>
    buildDocumentPdf(
      {
        assembly,
        document: actaMeta,
        body: { variant: "clean", source: "consolidated", blocks: text },
        generatedAt: new Date("2026-11-26T10:00:00Z"),
        ...extra,
      },
      "es",
    );
  const closingStack = (definition: ReturnType<typeof build>) =>
    (definition.content as Content[]).find(
      (node) =>
        typeof node === "object" &&
        node !== null &&
        "unbreakable" in node &&
        node.unbreakable === true,
    ) as { stack: Content[] } | undefined;

  it("ends with the record's closing, worded for whoever certifies", () => {
    const signature = {
      dataUrl: "data:image/png;base64,AAAA",
      width: 400,
      height: 160,
    };
    const definition = build({
      signature,
      signingClosing: {
        name: "Nombre Apellido",
        office: "Secretaría Ejecutiva",
        formula: ACTA_CLOSING_FORMULA,
      },
    });
    const stack = closingStack(definition)!;
    expect(stack).toBeDefined();
    const closing = JSON.stringify(stack);
    expect(closing).toContain("a fecha de la firma digital");
    expect(closing).toContain("Nombre Apellido");
    expect(closing).toContain("Secretaría Ejecutiva de la");
    // The formula, the signature, then the name and office in their box.
    expect(stack.stack).toHaveLength(3);
    expect(stack.stack[1]).toMatchObject({ image: "record-signature" });
    expect(definition.images?.["record-signature"]).toBe(signature.dataUrl);
    // The acta's own text comes first, untouched.
    expect(JSON.stringify(definition.content)).toContain(
      "Se levanta la sesión.",
    );
  });

  it("adds nothing to an acta's PDF that is not made to be signed", () => {
    const definition = build({});
    expect(closingStack(definition)).toBeUndefined();
    expect(JSON.stringify(definition.content)).not.toContain(
      "a fecha de la firma digital",
    );
    expect(definition.images?.["record-signature"]).toBeUndefined();
  });
});

describe("annotatedToPdf", () => {
  const { annotated } = consolidate(base, [
    { id: "a2", ops: opsB },
    { id: "a1", ops: opsA },
    { id: "t1", ops: opsC },
  ]);
  const nodes = annotatedToPdf(annotated, {
    links: new LinkRegistry(),
    codeOf: (id) => ({ a1: "CEUM 1", a2: "CEUCO 1", t1: "T1" })[id] ?? "?",
  });
  const flat = JSON.stringify(nodes);

  it("underlines inserted text, strikes removed text and marks the code", () => {
    const pieces = (nodes[1] as ContentText).text as ContentText[];
    expect(pieces).toContainEqual(
      expect.objectContaining({ text: "50 %", decoration: "lineThrough" }),
    );
    expect(pieces).toContainEqual(
      expect.objectContaining({ text: "40 %", decoration: "underline" }),
    );
    expect(pieces).toContainEqual(
      expect.objectContaining({ text: "CEUM 1", sup: true }),
    );
    expect(flat).toContain("Disposición adicional nueva.");
  });

  it("keeps deleted list items struck and unnumbered", () => {
    const items = listItems(nodes);
    // The struck item has no number; the next one carries on from before.
    expect(items[2]!.counter).toBeUndefined();
    expect(items[3]!.counter).toBe(2);
  });

  it("says in words what a change of format does, below the block as on screen", () => {
    const formatted = consolidate(base, [
      {
        id: "f1",
        ops: [
          {
            op: "replace",
            blockId: "b2",
            from: 12,
            to: 17,
            text: "final",
            baseText: "final",
            marks: [{ type: "bold", from: 0, to: 5 }],
          },
          {
            op: "replace",
            blockId: "l1",
            from: 0,
            to: 0,
            text: "",
            baseText: "",
            block: { type: "heading", level: 2 },
          },
        ],
      },
      {
        // A space made bold beside another change: nothing to show
        // (isShownFormatSegment), so neither marked nor told.
        id: "f2",
        ops: [
          {
            op: "replace",
            blockId: "b2",
            from: 11,
            to: 12,
            text: " ",
            baseText: " ",
            marks: [{ type: "bold", from: 0, to: 1 }],
          },
        ],
      },
    ]).annotated;
    const codeOf = (id: string) => (id === "f1" ? "CEUM 2" : "CEUM 3");
    const noteOf = (pieces: ContentText[]) =>
      pieces
        .filter((piece) => piece.style === "formatNote" || piece.sup)
        .map((piece) => (piece.sup ? `^${piece.text}` : piece.text))
        .join("");
    for (const locale of ["es", "en"] as const) {
      const es = locale === "es";
      const content = annotatedToPdf(formatted, {
        links: new LinkRegistry(),
        codeOf,
        formatLabel: createFormatLabeller(locale),
        formatWords: formatNoteWords(locale),
      });
      // The text keeps its place over a dotted line, in its new format,
      // followed by the amendment's code; the blank change is plain text.
      const pieces = (content[content.length - 1] as ContentText)
        .text as ContentText[];
      const at = pieces.findIndex((piece) => piece.text === "final");
      expect(pieces[at]).toMatchObject({
        bold: true,
        decoration: "underline",
        decorationStyle: "dotted",
      });
      expect(pieces[at + 1]).toMatchObject({ text: "CEUM 2", sup: true });
      expect(pieces[at - 1]).toMatchObject({ text: " " });
      expect(pieces[at - 1]!.decoration).toBeUndefined();
      expect(JSON.stringify(content)).not.toContain("CEUM 3");
      // Written once: never struck and written again.
      expect(pieces.filter((piece) => piece.text === "final")).toHaveLength(1);
      // What changes, on a line of its own after the text, as on screen.
      expect(noteOf(pieces)).toBe(
        es
          ? "^CEUM 2\nCambia el formato: «final» pasa a negrita"
          : "^CEUM 2\nFormat change: “final” becomes bold",
      );

      // The list item is a heading now, and says so after its text. The
      // words stay out of its bookmark.
      const heading = content[3] as ContentText;
      expect(heading.style).toBe("heading2");
      expect(noteOf(heading.text as ContentText[])).toBe(
        es
          ? "\nCambia el formato: pasa a título de nivel 2^CEUM 2"
          : "\nFormat change: becomes a level 2 heading^CEUM 2",
      );
      expect(heading.outlineText).toBeUndefined();
    }
    const outlined = annotatedToPdf(formatted, {
      links: new LinkRegistry(),
      outline: {},
      codeOf,
      formatLabel: createFormatLabeller("es"),
    });
    expect((outlined[3] as ContentText).outlineText).toBe("Primera fase");
  });

  it("tells a blank change of format when it is the block's one change", () => {
    const formatted = consolidate(base, [
      {
        id: "f2",
        ops: [
          {
            op: "replace",
            blockId: "b2",
            from: 11,
            to: 12,
            text: " ",
            baseText: " ",
            marks: [{ type: "bold", from: 0, to: 1 }],
          },
        ],
      },
    ]).annotated;
    const content = annotatedToPdf(formatted, {
      links: new LinkRegistry(),
      codeOf: () => "CEUM 3",
      formatLabel: createFormatLabeller("es"),
      formatWords: formatNoteWords("es"),
    });
    const pieces = (content[content.length - 1] as ContentText)
      .text as ContentText[];
    expect(pieces).toContainEqual(
      expect.objectContaining({ text: " ", decorationStyle: "dotted" }),
    );
    expect(pieces.at(-1)).toMatchObject({
      text: "«espacio» pasa a negrita",
      style: "formatNote",
    });
  });

  it("names every change of format in every language", () => {
    for (const locale of EXPORT_LOCALES) {
      const label = createFormatLabeller(locale);
      for (const code of FORMAT_CHANGE_CODES) {
        const text = label({ code, value: 3 });
        expect(text, `${locale} ${code}`).not.toBe("");
        expect(text).not.toContain("{");
      }
    }
  });
});

describe("labels", () => {
  it("interpolates named placeholders", () => {
    expect(interpolate("{a} y {b} {missing}", { a: 1, b: "dos" })).toBe(
      "1 y dos {missing}",
    );
  });

  it("falls back to the key path when a label is missing", () => {
    const t = createTranslator("en");
    expect(t("__missing__")).toBe("export.pdf.__missing__");
  });
});

// Rendering -----------------------------------------------------------------

describe("pdf rendering", () => {
  it("renders a clean document", async () => {
    const data: DocumentExportData = {
      assembly,
      document: meta,
      body: { variant: "clean", source: "working", blocks: base },
      generatedAt: new Date(),
    };
    const { pdf, pages } = await render(buildDocumentPdf(data, "es"));
    expect(pdf.startsWith("%PDF")).toBe(true);
    expect(pages).toBeGreaterThanOrEqual(1);
    expect(pdf).toContain("/Outlines");
  });

  it("renders an annotated document with its annex on a new page", async () => {
    const ordered = approvalOrder(amendments);
    const result = consolidate(
      base,
      ordered.map(({ id }) => ({ id, ops: opsById[id] ?? [] })),
    );
    const data: DocumentExportData = {
      assembly,
      document: meta,
      body: {
        variant: "annotated",
        blocks: result.annotated,
        codes: amendmentCodes(amendments),
        annex: buildAnnexRows({
          amendments,
          visibleIds: new Set(amendments.map((entry) => entry.id)),
          conflicts: result.conflicts,
        }),
      },
      generatedAt: new Date(),
    };
    const { pdf, pages } = await render(buildDocumentPdf(data, "en"));
    expect(pdf.startsWith("%PDF")).toBe(true);
    expect(pages).toBeGreaterThanOrEqual(2);
  });

  it("renders an empty annotated document and an empty annex", async () => {
    const data: DocumentExportData = {
      assembly,
      document: {
        ...meta,
        finalVote: null,
      },
      body: { variant: "annotated", blocks: [], codes: {}, annex: [] },
      generatedAt: new Date(),
    };
    const { pages } = await render(buildDocumentPdf(data, "es"));
    expect(pages).toBe(2);
  });

  it("dates the annotated legend in Madrid, and only the annotated", () => {
    const at = new Date("2026-12-12T15:40:00Z");
    const flat = (body: DocumentExportData["body"]) =>
      JSON.stringify(
        buildDocumentPdf(
          { assembly, document: meta, body, generatedAt: at },
          "es",
        ).content as Content,
      );
    const when = formatExportDateTime(at, "es");
    // 15:40 UTC is 16:40 in Madrid in December.
    expect(when).toContain("16:40");
    expect(
      flat({ variant: "annotated", blocks: [], codes: {}, annex: [] }),
    ).toContain(`Generado el ${when}.`);
    expect(
      flat({ variant: "clean", source: "base", blocks: base }),
    ).not.toContain("Generado el");
  });

  it("marks the annex for internal use only when it names an office", () => {
    const annex = buildAnnexRows({
      amendments,
      visibleIds: new Set(amendments.map((entry) => entry.id)),
      conflicts: [],
    });
    const flat = (namesExecutiveOffices?: boolean) =>
      JSON.stringify(
        buildDocumentPdf(
          {
            assembly,
            document: meta,
            body: {
              variant: "annotated",
              blocks: [],
              codes: {},
              annex,
              ...(namesExecutiveOffices === undefined
                ? {}
                : { namesExecutiveOffices }),
            },
            generatedAt: new Date(),
          },
          "es",
        ).content as Content,
      );
    const line = createTranslator("es")("annex.internalUse");
    expect(line).toContain("uso interno");
    expect(flat(true)).toContain(line);
    expect(flat(false)).not.toContain(line);
    expect(flat()).not.toContain(line);
  });

  it("escapes nothing and embeds no remote content", () => {
    const definition = buildDocumentPdf(
      {
        assembly,
        document: meta,
        body: {
          variant: "clean",
          source: "base",
          blocks: [p("x", "<img src=x onerror=alert(1)>", [])],
        },
        generatedAt: new Date(),
      },
      "es",
    );
    const flat = JSON.stringify(definition.content as Content);
    expect(flat).toContain("<img src=x onerror=alert(1)>");
    expect(flat).not.toContain('"image"');
  });

  it("fills the template's approval line once approved, and leaves it out before", () => {
    const blocks = [
      p(
        "approval",
        "Aprobada por [Mayoría] en la 80.ª Asamblea General Ordinaria el [Día] de noviembre de 2026.",
      ),
      p("body", "Texto de la resolución."),
    ];
    const flatFor = (finalVote: ExportDocumentMeta["finalVote"]) =>
      JSON.stringify(
        buildDocumentPdf(
          {
            assembly,
            document: { ...meta, finalVote },
            body: { variant: "clean", source: "consolidated", blocks },
            generatedAt: new Date(),
          },
          "es",
        ).content as Content,
      );

    const approved = flatFor(meta.finalVote);
    expect(approved).toContain(
      "Aprobada por mayoría de dos tercios en la 80.ª Asamblea General Ordinaria el 22 de noviembre de 2026.",
    );
    expect(approved).not.toContain("[Mayoría]");
    // The text says it: no second line under the title.
    expect(approved).not.toContain("Aprobado en la 80.ª AGO");

    const pending = flatFor(null);
    expect(pending).not.toContain("[Mayoría]");
    expect(pending).toContain("Texto de la resolución.");

    // An assent the Mesa marked unanimous reads so; a plain one, assent.
    const assent = {
      ...meta.finalVote!,
      method: "assent" as const,
      inFavor: 0,
      against: 0,
      abstentions: 0,
    };
    expect(flatFor({ ...assent, unanimous: true })).toContain(
      "Aprobada por unanimidad en la 80.ª Asamblea General Ordinaria",
    );
    expect(flatFor(assent)).toContain(
      "Aprobada por asentimiento en la 80.ª Asamblea General Ordinaria",
    );
  });

  it("words a final vote by assent as the approval line does, without counts", () => {
    const flatFor = (
      finalVote: ExportDocumentMeta["finalVote"],
      locale: "es" | "en" = "es",
    ) =>
      JSON.stringify(
        buildDocumentPdf(
          {
            assembly,
            document: { ...meta, finalVote },
            body: {
              variant: "clean",
              source: "consolidated",
              blocks: [p("body", "Texto de la resolución.")],
            },
            generatedAt: new Date(),
          },
          locale,
        ).content as Content,
      );
    const assent = {
      ...meta.finalVote!,
      method: "assent" as const,
      majority: "simple" as const,
      inFavor: 0,
      against: 0,
      abstentions: 0,
    };

    const plain = flatFor(assent);
    expect(plain).toContain(
      "Aprobado en la 80.ª AGO el 22 de noviembre de 2026 por asentimiento.",
    );
    expect(plain).not.toContain("votos a favor");
    expect(flatFor({ ...assent, unanimous: true })).toContain(
      "Aprobado en la 80.ª AGO el 22 de noviembre de 2026 por unanimidad.",
    );
    // Official text: in Spanish in a PDF of any language, as the
    // template's approval line it stands for.
    const english = flatFor({ ...assent, unanimous: true }, "en");
    expect(english).toContain(
      "Aprobado en la 80.ª AGO el 22 de noviembre de 2026 por unanimidad.",
    );
    expect(english).not.toContain("Approved");
    expect(flatFor(meta.finalVote!, "en")).toContain(
      "por mayoría de dos tercios (votos a favor: 40, en contra: 2, abstenciones: 1).",
    );
    // A counted vote keeps its majority and counts, whatever `unanimous`.
    expect(flatFor({ ...meta.finalVote!, unanimous: true })).toContain(
      "por mayoría de dos tercios (votos a favor: 40, en contra: 2, abstenciones: 1).",
    );
  });

  it("words a rejected final vote with the figure and base it fell short of (ENM-6)", () => {
    const vote = meta.finalVote!;
    const lineFor = (finalVote: Partial<NonNullable<typeof vote>>) =>
      finalVoteText(
        { ...meta, finalVote: { ...vote, ...finalVote } },
        assembly,
      );
    const rejected = { result: "rejected" as const };

    expect(
      lineFor({
        ...rejected,
        inFavor: 19,
        against: 3,
        abstentions: 5,
        rejectionBase: { threshold: 20, denominator: 30, of: "present" },
      }),
    ).toBe(
      "Rechazado en la 80.ª AGO el 22 de noviembre de 2026 (votos a favor: 19, en contra: 3, abstenciones: 5); requería mayoría de dos tercios: 20 votos a favor sobre 30 miembros presentes.",
    );
    expect(
      lineFor({
        ...rejected,
        inFavor: 17,
        against: 5,
        abstentions: 5,
        rejectionBase: { threshold: 18, denominator: 27, of: "valid_votes" },
      }),
    ).toBe(
      "Rechazado en la 80.ª AGO el 22 de noviembre de 2026 (votos a favor: 17, en contra: 5, abstenciones: 5); requería mayoría de dos tercios: 18 votos a favor sobre 27 votos válidos.",
    );
    // A secret vote adds its null ballots.
    const secret = {
      ...rejected,
      method: "secret" as const,
      majority: "absolute" as const,
      inFavor: 15,
      against: 10,
      abstentions: 0,
      blank: 2,
      invalid: 1,
      rejectionBase: { threshold: 16, denominator: 30, of: "present" as const },
    };
    expect(lineFor(secret)).toBe(
      "Rechazado en la 80.ª AGO el 22 de noviembre de 2026 (votos a favor: 15, en contra: 10, en blanco: 2, nulos: 1); requería mayoría absoluta: 16 votos a favor sobre 30 miembros presentes.",
    );
    // A simple majority has no fixed figure: only the majority.
    expect(
      lineFor({
        ...rejected,
        majority: "simple",
        inFavor: 10,
        against: 12,
        abstentions: 3,
      }),
    ).toBe(
      "Rechazado en la 80.ª AGO el 22 de noviembre de 2026 (votos a favor: 10, en contra: 12, abstenciones: 3); requería mayoría simple.",
    );
    // The approval line names no null ballots.
    expect(
      lineFor({
        method: "secret",
        inFavor: 20,
        against: 5,
        abstentions: 0,
        blank: 0,
        invalid: 3,
      }),
    ).toBe(
      "Aprobado en la 80.ª AGO el 22 de noviembre de 2026 por mayoría de dos tercios (votos a favor: 20, en contra: 5, en blanco: 0).",
    );
    // Official text: in Spanish in a PDF of any language.
    const english = JSON.stringify(
      buildDocumentPdf(
        {
          assembly,
          document: { ...meta, finalVote: { ...vote, ...secret } },
          body: {
            variant: "clean",
            source: "consolidated",
            blocks: [p("body", "Texto de la resolución.")],
          },
          generatedAt: new Date(),
        },
        "en",
      ).content as Content,
    );
    expect(english).toContain(
      "requería mayoría absoluta: 16 votos a favor sobre 30 miembros presentes.",
    );
    expect(english).toContain("nulos: 1");
  });
});

// Template ------------------------------------------------------------------

/** The layers of a page's background (the watermark, then the band). */
function background(definition: TDocumentDefinitions): { svg: string }[] {
  const page = (
    definition.background as (page: number) => {
      stack: { svg: string }[];
    }
  )(1);
  return page.stack;
}

describe("images", () => {
  // A 1x1 red PNG.
  const PNG =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
  const ASSET = "q8w2e9r1t7y3u6i4o0p5a2s8";
  const picture = (id: string, width: number, height: number): Block => ({
    id,
    type: "image",
    image: { asset: ASSET, width, height, alt: "Organigrama" },
    text: "",
    marks: [],
  });

  it("draws an image at its size, never wider than the text", () => {
    const images = { [ASSET]: { dataUrl: PNG, width: 3000, height: 1500 } };
    const [small, large] = blocksToPdf(
      [picture("img1", 200, 100), picture("img2", 3000, 1500)],
      { links: new LinkRegistry(), images },
    ) as { image: string; width: number; height: number }[];
    expect(small).toMatchObject({
      image: pdfImageKey(ASSET),
      width: 150,
      height: 75,
    });
    expect(large!.width).toBeCloseTo(595.28 - 85 - 85.6, 1);
    expect(large!.height).toBeCloseTo(large!.width / 2, 1);
  });

  it("leaves the description where an image could not be loaded", () => {
    const [node] = blocksToPdf([picture("img3", 10, 10)], {
      links: new LinkRegistry(),
    }) as ContentText[];
    expect(node).toMatchObject({ text: "[Organigrama]", italics: true });
  });

  it("embeds an image once, however often the text shows it", async () => {
    // Opaque, so it is one image object (a transparent one adds its mask).
    const opaque = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "#792225" },
    })
      .png()
      .toBuffer();
    const dataUrl = `data:image/png;base64,${opaque.toString("base64")}`;
    const { pdf } = await render(
      buildDocumentPdf(
        {
          assembly,
          document: meta,
          body: {
            variant: "clean",
            source: "base",
            blocks: [picture("img4", 10, 10), picture("img5", 10, 10)],
          },
          generatedAt: new Date(),
          images: { [ASSET]: { dataUrl, width: 2, height: 2 } },
        },
        "es",
      ),
    );
    expect((pdf.match(/\/Subtype \/Image/g) ?? []).length).toBe(1);
  });
});

describe("CREUP template", () => {
  const heading = (id: string, level: number, text: string): Block => ({
    id,
    type: "heading",
    level,
    text,
    marks: [],
  });

  const headings = [
    heading("a", 1, "Áreas de trabajo"),
    heading("b", 2, "Trabajo individual"),
    heading("c", 3, "Trabajo realizado"),
    heading("d", 4, "Dominios"),
  ];
  type HeadingNode = Content & {
    style?: string;
    headlineLevel?: number;
    table?: { body: ContentText[][] };
    layout?: { fillColor?: () => string | null };
  };

  it("draws level 1 on a burgundy bar and level 3 in a box, keeping bookmarks", () => {
    const nodes = blocksToPdf(headings, {
      links: new LinkRegistry(),
      outline: {},
    }) as HeadingNode[];
    expect(nodes.map((node) => node.headlineLevel)).toEqual([1, 2, 3, 4]);
    const bar = nodes[0]!;
    expect(bar.layout!.fillColor!()).toBe(BRAND_RED);
    expect(bar.table!.body[0]![0]).toMatchObject({
      style: "barHeading",
      outline: true,
      outlineText: "Áreas de trabajo",
    });
    expect(nodes[2]!.layout!.fillColor!()).toBeNull();
    expect(nodes[1]).toMatchObject({ style: "heading2", outline: true });
  });

  it("nests each bookmark under the nearest higher heading", () => {
    const nodes = blocksToPdf(
      [
        heading("a", 1, "Áreas"),
        heading("b", 1, "Valoración"),
        heading("c", 2, "Individual"),
        heading("d", 3, "Realizado"),
        heading("e", 4, "Dominios"),
        heading("f", 3, "Pendiente"),
        heading("g", 2, "Comisión"),
      ],
      { links: new LinkRegistry(), outline: { parentId: "doc" } },
    ) as HeadingNode[];
    const marks = nodes.map((node) => {
      const text = (
        node.table ? node.table.body[0]![0] : node
      ) as ContentText & {
        id?: string;
      };
      return [text.outlineText, text.id, text.outlineParentId];
    });
    expect(marks).toEqual([
      ["Áreas", "doc-heading-1", "doc"],
      ["Valoración", "doc-heading-2", "doc"],
      ["Individual", "doc-heading-3", "doc-heading-2"],
      ["Realizado", "doc-heading-4", "doc-heading-3"],
      ["Dominios", "doc-heading-5", "doc-heading-4"],
      ["Pendiente", "doc-heading-6", "doc-heading-3"],
      ["Comisión", "doc-heading-7", "doc-heading-2"],
    ]);
  });

  it("draws a draft's watermark as outlines, not selectable text", () => {
    const data: DocumentExportData = {
      assembly,
      document: meta,
      body: { variant: "clean", source: "working", blocks: base },
      generatedAt: new Date(),
    };
    const definition = buildDocumentPdf(data, "es", brand);
    expect(definition.watermark).toBeUndefined();
    const [watermark, band] = background(definition);
    expect(watermark!.svg).toMatch(/fill-opacity="0.07" d="M/);
    expect(watermark!.svg).not.toContain("<text");
    expect(band!.svg).toContain(`fill="${BRAND_RED}"`);
    // Without the letterhead's font, pdfmake's own watermark stands in.
    expect(buildDocumentPdf(data, "es").watermark).toMatchObject({
      text: "BORRADOR",
    });
  });

  it("colours links, makes them work and keeps their references", () => {
    const nodes = blocksToPdf(
      [
        p("x", "Ver la web y esto", [
          { type: "link", from: 4, to: 10, href: "https://creup.es" },
          { type: "link", from: 13, to: 17, href: "javascript:alert(1)" },
        ]),
      ],
      { links: new LinkRegistry() },
    );
    const pieces = (nodes[0] as ContentText).text as ContentText[];
    expect(pieces).toContainEqual(
      expect.objectContaining({
        text: "la web",
        color: LINK_BLUE,
        link: "https://creup.es",
        decoration: "underline",
      }),
    );
    expect(pieces).toContainEqual(
      expect.objectContaining({ text: "[1]", sup: true }),
    );
    // An unsafe link stays plain text.
    expect(pieces.find((piece) => piece.text === "esto")).not.toHaveProperty(
      "link",
    );
  });

  it("lays out the letterhead: logos, band and footer", () => {
    const data: DocumentExportData = {
      assembly,
      document: meta,
      body: { variant: "clean", source: "base", blocks: base },
      generatedAt: new Date(),
    };
    const definition = buildDocumentPdf(data, "es", brand);
    expect(Object.keys(definition.images ?? {})).toEqual([
      "creupLogo",
      "esuLogo",
    ]);
    const header = JSON.stringify((definition.header as () => Content)());
    expect(header).toContain('"image":"creupLogo"');
    expect(header).toContain('"image":"esuLogo"');

    const layers = background(definition);
    // A published text has no watermark: the band alone.
    expect(layers).toHaveLength(1);
    const band = layers[0]!;
    expect(band.svg).toContain(`fill="${BRAND_RED}"`);
    // The label, drawn as glyph outlines.
    expect(band.svg).toMatch(/<path [^>]*rotate\(-90\)[^>]*d="M/);

    const footer = JSON.stringify(
      (definition.footer as (page: number, total: number) => Content)(3, 12),
    );
    expect(footer).toContain('"link":"https://www.creup.es/"');
    expect(footer).toContain('"link":"mailto:info@creup.es"');
    expect(footer).toContain(
      '{"text":"3","bold":true},{"text":" de "},{"text":"12","bold":true}',
    );
    // This fixture is a resolution: no cover.
    expect(definition.content).not.toContainEqual(
      expect.objectContaining({ style: "coverTitle" }),
    );

    // Without the letterhead files the band keeps no label.
    const bare = buildDocumentPdf(data, "en");
    expect(bare.images).toBeUndefined();
    expect(background(bare)[0]!.svg).not.toContain("<path");
  });

  it("renders the letterhead into every page, embedding the logos once", async () => {
    const blocks = Array.from({ length: 120 }, (_, index) =>
      p(`p${index}`, "Texto de relleno para ocupar varias páginas. ".repeat(6)),
    );
    const { pdf, pages } = await render(
      buildDocumentPdf(
        {
          assembly,
          document: meta,
          body: { variant: "clean", source: "base", blocks },
          generatedAt: new Date(),
        },
        "es",
        brand,
      ),
    );
    expect(pages).toBeGreaterThan(3);
    expect((pdf.match(/\/Subtype \/Image/g) ?? []).length).toBeLessThanOrEqual(
      4,
    );
    // Laying out several pages takes some 2 s alone, several times that
    // under pnpm verify's load: only a layout that hangs fails this.
  }, 60_000);

  it("names the kind of document on the band", () => {
    const label = (kind: ExportDocumentMeta["kind"]) => bandLabelKey(kind);
    expect(label("internal_motion")).toBe("internalMotion");
    expect(label("regulation")).toBe("ownRegulations");
    expect(label("statutes")).toBe("ownRegulations");
    expect(label("positioning")).toBe("positioning");
    expect(label("resolution")).toBe("resolution");
    expect(label("report")).toBe("internalDocument");
    expect(createTranslator("es")("band.internalMotion")).toBe(
      "Moción interna",
    );
  });

  it("opens a positioning with a cover and counts pages after it", async () => {
    const data: DocumentExportData = {
      assembly,
      document: {
        ...meta,
        kind: "positioning",
        title: "Posicionamiento sobre becas",
      },
      body: { variant: "clean", source: "base", blocks: base },
      generatedAt: new Date(),
    };
    const definition = buildDocumentPdf(data, "es", brand);
    expect((definition.content as Content[])[0]).toMatchObject({
      text: "POSICIONAMIENTO SOBRE BECAS",
      style: "coverTitle",
      pageBreak: "after",
    });
    const header = definition.header as (page: number) => Content | null;
    const footer = definition.footer as (
      page: number,
      total: number,
    ) => Content | null;
    expect(header(1)).toBeNull();
    expect(footer(1, 5)).toBeNull();
    expect(JSON.stringify(footer(2, 5))).toContain(
      '{"text":"1","bold":true},{"text":" de "},{"text":"4","bold":true}',
    );
    const { pages } = await render(definition);
    expect(pages).toBeGreaterThanOrEqual(2);
  });

  it("numbers PDF lists with their marker and start", () => {
    const item = (id: string, text: string, extra: Partial<Block> = {}) => ({
      ...li(id, text, 0, "ordered"),
      ...extra,
    });
    const nodes = blocksToPdf(
      [
        item("a", "Primero", { marker: "a)" }),
        item("b", "Segundo", { marker: "a)" }),
        p("c", "Párrafo intermedio."),
        item("d", "Tercero", { marker: "a)", start: 3 }),
        item("e", "Cuarto", { marker: "I." }),
      ],
      { links: new LinkRegistry() },
    );
    expect(listItems(nodes).map(markerText)).toEqual(["a)", "b)", "c)", "I."]);
  });

  it("draws a narrower table in its place, with its cells' sides", () => {
    const cell = {
      table: "sig",
      row: "r1",
      cell: "c1",
      borders: { top: "thick", right: "none", bottom: "none", left: "none" },
      tableWidth: 48,
      tableAlign: "center",
    } as const;
    const [node] = blocksToPdf(
      [
        { ...p("n", "Nombre Apellido"), cell },
        { ...p("o", "Tesorero"), cell },
      ],
      { links: new LinkRegistry() },
    ) as unknown as {
      table: { widths: number[]; body: { border?: boolean[] }[][] };
      layout: {
        hLineWidth: (i: number) => number;
        vLineWidth: (i: number) => number;
      };
      margin: number[];
    }[];
    const text = 595.28 - 85 - 85.6;
    // Its columns, padding and rules take 48 % of the text, centred.
    const total = node!.table.widths.reduce((sum, width) => sum + width, 0);
    expect(total + 10 + 0.75 + 0.75).toBeCloseTo(text * 0.48, 1);
    expect(node!.margin[0]).toBeCloseTo((text * 0.52) / 2, 1);
    // Left, top, right, bottom: only the line above the name.
    expect(node!.table.body[0]![0]!.border).toEqual([
      false,
      true,
      false,
      false,
    ]);
    expect(node!.layout.hLineWidth(0)).toBe(1.5);
    expect(node!.layout.hLineWidth(1)).toBe(0.75);
    expect(node!.layout.vLineWidth(0)).toBe(0.75);

    const [blue] = blocksToPdf(
      [{ ...p("x", "Azul"), cell: { ...cell, borderColor: "blue" } }],
      { links: new LinkRegistry() },
    ) as unknown as {
      table: { body: { borderColor?: (string | undefined)[] }[][] };
    }[];
    // Left, top, right, bottom: a hidden side has no colour to draw.
    expect(blue!.table.body[0]![0]!.borderColor).toEqual([
      undefined,
      "#163866",
      undefined,
      undefined,
    ]);
  });

  it("draws tables with header rows, spans and widths that fit the page", async () => {
    const at = (row: string, cell: string, extra = {}) => ({
      table: "tab1",
      row,
      cell,
      ...extra,
    });
    const cellBlock = (id: string, text: string, cell: Block["cell"]) => ({
      ...p(id, text),
      cell,
    });
    const blocks: Block[] = [
      cellBlock("c1", "Órgano/organismo", at("r1", "a", { header: true })),
      cellBlock("c2", "Fecha", at("r1", "b", { header: true })),
      cellBlock("c3", "Descripción", at("r1", "c", { header: true })),
      cellBlock("c4", "Vocalía de Relaciones Internacionales", at("r2", "d")),
      cellBlock("c5", "05/03/2026", at("r2", "e")),
      cellBlock(
        "c6",
        "Contestación de encuesta de ESU sobre IA y digitalización en las universidades.",
        at("r2", "f"),
      ),
      cellBlock(
        "c7",
        "Explicación breve que ocupa dos",
        at("r3", "g", { colspan: 2 }),
      ),
      cellBlock("c8", "Resto", at("r3", "h")),
    ];
    const [node] = blocksToPdf(blocks, { links: new LinkRegistry() }) as {
      table: {
        headerRows: number;
        widths: number[];
        body: Record<string, unknown>[][];
      };
    }[];
    expect(node!.table.headerRows).toBe(1);
    expect(node!.table.body[0]![0]).toMatchObject({
      fillColor: BRAND_RED,
      color: "#ffffff",
    });
    // The spanning cell, then pdfmake's placeholder for what it covers.
    expect(node!.table.body[2]![0]).toMatchObject({ colSpan: 2 });
    expect(node!.table.body[2]![1]).toEqual({});
    // pdfmake adds each cell's padding (5 pt a side) and the rules (0.75 pt)
    // to the widths: with them, the table fills the text width exactly.
    const columns = node!.table.widths.length;
    const total = node!.table.widths.reduce((sum, width) => sum + width, 0);
    expect(total + columns * 10 + (columns + 1) * 0.75).toBeCloseTo(
      595.28 - 85 - 85.6,
      1,
    );
    // The date column is wide enough for its date.
    expect(node!.table.widths[1]).toBeGreaterThan(60);

    const { pages } = await render(
      buildDocumentPdf(
        {
          assembly,
          document: meta,
          body: { variant: "clean", source: "base", blocks },
          generatedAt: new Date(),
        },
        "es",
      ),
    );
    expect(pages).toBe(1);
  });

  it("fills cells from the palette, with the text colour of each fill", () => {
    const cell = (id: string, extra: Partial<Block["cell"]>) => ({
      ...p(id, id),
      cell: { table: "fill", row: "r1", cell: `c${id}`, ...extra },
    });
    const [node] = blocksToPdf(
      [
        // A header without a fill keeps the template's burgundy.
        cell("h", { header: true }),
        // Content saved before the palette: `shade` is beige.
        cell("s", { shade: true }),
        cell("n", {}),
        cell("b", { fill: "blue" }),
        cell("g", { fill: "lightGrey" }),
        // A header with a fill takes the fill, and stays bold.
        cell("hg", { header: true, fill: "green" }),
      ],
      { links: new LinkRegistry() },
    ) as {
      table: {
        body: { fillColor?: string; color?: string; bold?: boolean }[][];
      };
    }[];
    expect(
      node!.table.body[0]!.map((entry) => [
        entry.fillColor,
        entry.color,
        entry.bold ?? false,
      ]),
    ).toEqual([
      [BRAND_RED, "#ffffff", true],
      [CELL_FILLS.beige.hex, CELL_FILL_TEXT.dark, false],
      [undefined, undefined, false],
      [CELL_FILLS.blue.hex, CELL_FILL_TEXT.light, false],
      [CELL_FILLS.lightGrey.hex, CELL_FILL_TEXT.dark, false],
      [CELL_FILLS.green.hex, CELL_FILL_TEXT.light, true],
    ]);
    // Every fill of the palette reaches the PDF with its own colours.
    for (const name of CELL_FILL_NAMES) {
      const [filled] = blocksToPdf([cell("x", { fill: name })], {
        links: new LinkRegistry(),
      }) as { table: { body: { fillColor?: string; color?: string }[][] } }[];
      expect(filled!.table.body[0]![0]).toMatchObject({
        fillColor: CELL_FILLS[name].hex,
        color: CELL_FILL_TEXT[CELL_FILLS[name].text],
      });
    }
  });

  it("gives links and headings in a filled cell the cell's text colour", () => {
    const at = (cellId: string, extra: Partial<Block["cell"]> = {}) => ({
      table: "ink",
      row: "r1",
      cell: cellId,
      ...extra,
    });
    const link: Block = {
      ...p("l", "Enlace"),
      marks: [{ type: "link", from: 0, to: 6, href: "https://creup.es" }],
    };
    const [node] = blocksToPdf(
      [
        { ...link, id: "l1", cell: at("a", { fill: "blue" }) },
        {
          id: "h1",
          type: "heading",
          level: 2,
          text: "Título",
          marks: [],
          cell: at("a", { fill: "blue" }),
        },
        // An unfilled cell keeps the link's own colour.
        { ...link, id: "l2", cell: at("b") },
      ],
      { links: new LinkRegistry() },
    ) as {
      table: {
        body: {
          stack: { color?: string; text: { color?: string }[] }[];
        }[][];
      };
    }[];
    const [filled, plain] = node!.table.body[0]!;
    expect(filled!.stack[0]!.text.map((inline) => inline.color)).toEqual([
      CELL_FILL_TEXT.light,
      CELL_FILL_TEXT.light,
    ]);
    expect(filled!.stack[1]!.color).toBe(CELL_FILL_TEXT.light);
    expect(plain!.stack[0]!.text[0]!.color).toBe(LINK_BLUE);
  });

  it("sets wide tables in smaller type, cell by cell", () => {
    const cells = Array.from({ length: 8 }, (_, index) => ({
      ...p(`w${index}`, `Celda ${index}`),
      cell: { table: "wide", row: "r1", cell: `c${index}` },
    }));
    const [node] = blocksToPdf(cells, { links: new LinkRegistry() }) as {
      table: { body: { stack: { fontSize?: number }[] }[][] };
    }[];
    expect(node!.table.body[0]!.map((cell) => cell.stack[0]!.fontSize)).toEqual(
      Array.from({ length: 8 }, () => 8),
    );
    // Up to five columns keep the body's size.
    const [narrow] = blocksToPdf(cells.slice(0, 5), {
      links: new LinkRegistry(),
    }) as { table: { body: { stack: { fontSize?: number }[] }[][] } }[];
    expect(narrow!.table.body[0]![0]!.stack[0]!.fontSize).toBeUndefined();
  });

  it("aligns centred and right-aligned blocks", () => {
    const nodes = blocksToPdf(
      [
        { ...p("r1", "Última actualización"), align: "right" },
        { ...p("r2", "Firma"), align: "center" },
        p("r3", "Normal"),
      ],
      { links: new LinkRegistry() },
    ) as ContentText[];
    expect(nodes.map((node) => node.alignment)).toEqual([
      "right",
      "center",
      undefined,
    ]);
  });
});

// Render process --------------------------------------------------------------

/** A PDF's bytes without what changes on every run: its date and file id. */
function stable(pdf: Buffer): string {
  return pdf
    .toString("latin1")
    .replace(/\(D:\d{14}Z\)/g, "(D:)")
    .replace(/\/ID \[<[0-9a-f]+> <[0-9a-f]+>\]/gi, "/ID []");
}

describe("render process", () => {
  // These renders take some 20 s alone; under pnpm verify's load far more
  // (RENDER_TEST_LIMITS), so they run with its time and its test timeout.

  const fonts = Object.fromEntries(
    PDF_FONT_FILES.map((name) => [
      name,
      readFileSync(resolve(FONTS_DIR, name)),
    ]),
  ) as Record<PdfFontFile, Buffer>;

  // Built twice from the same data: pdfmake writes into the nodes it lays out.
  const cases: [string, () => TDocumentDefinitions][] = [
    [
      "a positioning with its cover, headings, page counts and letterhead",
      () =>
        buildDocumentPdf(
          {
            assembly,
            document: { ...meta, kind: "positioning" },
            body: {
              variant: "clean",
              source: "base",
              blocks: [
                ...base,
                ...Array.from({ length: 60 }, (_, index) =>
                  index % 15 === 14
                    ? {
                        id: `h${index}`,
                        type: "heading" as const,
                        level: index % 2 === 0 ? 1 : 3,
                        text: `Artículo ${index}`,
                        marks: [],
                      }
                    : p(`f${index}`, "Texto de relleno. ".repeat(20)),
                ),
              ],
            },
            generatedAt: new Date("2026-11-20T10:00:00Z"),
          },
          "es",
          brand,
        ),
    ],
    [
      "an annotated text with its annex, as a draft without letterhead",
      () => {
        const result = consolidate(
          base,
          approvalOrder(amendments).map(({ id }) => ({
            id,
            ops: opsById[id] ?? [],
          })),
        );
        return buildDocumentPdf(
          {
            assembly,
            document: meta,
            body: {
              variant: "annotated",
              blocks: result.annotated,
              codes: amendmentCodes(amendments),
              annex: buildAnnexRows({
                amendments,
                visibleIds: new Set(amendments.map((entry) => entry.id)),
                conflicts: result.conflicts,
              }),
            },
            generatedAt: new Date("2026-11-20T10:00:00Z"),
          },
          "en",
        );
      },
    ],
    [
      "a justified text whose words change style inside (pdfJustify.ts)",
      () => ({
        pageSize: { width: 300, height: 800 },
        pageMargins: 20,
        defaultStyle: { font: "Raleway" },
        content: [
          {
            alignment: "justify",
            text: Array.from({ length: 8 }, () => [
              "Las ",
              { text: "pre", bold: true },
              "enmiendas y las ",
              { text: "sub", italics: true },
              "secciones del texto. ",
            ]).flat(),
          },
        ],
      }),
    ],
  ];

  it.each(cases)(
    "renders %s exactly as pdfmake does in this process",
    async (_, build) => {
      const [here, { pdf: there }] = await Promise.all([
        pdfmake.createPdf(withPdfFontFallbacks(build())).getBuffer(),
        renderPdf(build(), fonts, RENDER_TEST_LIMITS),
      ]);
      expect(there.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      expect(stable(there)).toBe(stable(here));
    },
    renderTestTimeout(),
  );

  it(
    "draws the band and the watermark there as the brand's font draws them here",
    async () => {
      // The export worker's brand has no font (loadBrand): the app leaves
      // placeholders and the render process draws them (brandOutline.ts),
      // which must give the PDF the tests' brand gives here, byte for byte.
      // A draft (the watermark) of an executive report, whose band names the
      // association in full and starts higher.
      const { labelFont: _font, ...workerBrand } = brand;
      const build = (letterhead: ExportBrand) =>
        buildDocumentPdf(
          {
            assembly,
            document: { ...meta, kind: "executive_report" },
            body: { variant: "clean", source: "working", blocks: base },
            generatedAt: new Date("2026-11-20T10:00:00Z"),
          },
          "es",
          letterhead,
        );
      const json = serializePdfDefinition(build(workerBrand));
      expect(json.split(PDF_OUTLINE_KEY)).toHaveLength(3);
      expect(serializePdfDefinition(build(brand))).not.toContain(
        PDF_OUTLINE_KEY,
      );
      const [here, { pdf: there }] = await Promise.all([
        pdfmake.createPdf(withPdfFontFallbacks(build(brand))).getBuffer(),
        renderPdf(build(workerBrand), fonts, RENDER_TEST_LIMITS),
      ]);
      expect(stable(there)).toBe(stable(here));
    },
    renderTestTimeout(),
  );

  it(
    "answers an outline that fails to draw as failed, not invalid",
    async () => {
      // The outline code throwing there is named in the log, never read as
      // a definition that does not parse.
      await expect(
        renderPdf(
          {
            content: ["Texto"],
            background: {
              [PDF_OUTLINE_KEY]: { kind: "watermark", label: null },
            },
          } as unknown as TDocumentDefinitions,
          fonts,
          RENDER_TEST_LIMITS,
        ),
      ).rejects.toThrow("PDF render failed");
    },
    renderTestTimeout(),
  );

  it(
    "lays out letters Raleway lacks in its latin-ext cut",
    async () => {
      const { pdf } = await renderPdf(
        {
          content: [
            { text: "Gwosć y Łódź", bold: true },
            { text: ["Gdańsk, ", { text: "Plzeň", italics: true }] },
          ],
          defaultStyle: { font: "Raleway" },
        },
        fonts,
        RENDER_TEST_LIMITS,
      );
      expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      // Both families are embedded, in bold, regular and italics: Raleway
      // and its latin-ext cut.
      expect(pdf.toString("latin1").match(/\/FontFile2\b/g)?.length).toBe(6);
    },
    renderTestTimeout(),
  );

  it("refuses a definition JSON cannot carry before starting the process", async () => {
    const definition = buildDocumentPdf(
      {
        assembly,
        document: meta,
        body: { variant: "clean", source: "base", blocks: base },
        generatedAt: new Date(),
      },
      "es",
    );
    definition.footer = () => null;
    await expect(renderPdf(definition, fonts)).rejects.toThrow(
      "definition.footer is an untagged function",
    );
    expect(() =>
      serializePdfDefinition({
        content: [{ text: "x", date: new Date() }],
      } as never),
    ).toThrow("not plain data");
  });

  it("stops a render that runs out of time, without retrying it", async () => {
    const definition = buildDocumentPdf(
      {
        assembly,
        document: meta,
        body: { variant: "clean", source: "base", blocks: base },
        generatedAt: new Date(),
      },
      "es",
    );
    await expect(
      renderPdf(definition, fonts, {
        ...PDF_RENDER_LIMITS,
        timeoutMs: 1,
      }),
    ).rejects.toBeInstanceOf(PdfRenderLimitError);
  });

  it("renders one at a time, in the order asked, whichever queue asks", async () => {
    const log: string[] = [];
    let release!: () => void;
    const first = withRenderSlot(async () => {
      log.push("first:start");
      await new Promise<void>((resolve) => (release = resolve));
      log.push("first:end");
      return 1;
    });
    const second = withRenderSlot(async () => {
      log.push("second");
      return 2;
    });
    const third = withRenderSlot(async () => {
      log.push("third");
      throw new Error("failed");
    });
    const fourth = withRenderSlot(async () => {
      log.push("fourth");
      return 4;
    });
    await Promise.resolve();
    expect(log).toEqual(["first:start"]);
    release();
    await expect(first).resolves.toBe(1);
    await expect(second).resolves.toBe(2);
    await expect(third).rejects.toThrow("failed");
    // A failed render hands the slot on too.
    await expect(fourth).resolves.toBe(4);
    expect(log).toEqual([
      "first:start",
      "first:end",
      "second",
      "third",
      "fourth",
    ]);
  });

  it(
    "reports the render's memory and its wait for the slot",
    async () => {
      const definition = buildDocumentPdf(
        {
          assembly,
          document: meta,
          body: { variant: "clean", source: "base", blocks: base },
          generatedAt: new Date(),
        },
        "es",
      );
      const result = await renderPdf(definition, fonts, RENDER_TEST_LIMITS);
      expect(result.pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      expect(result.waitedMs).toBeGreaterThanOrEqual(0);
      expect(result.maxRssKb).toBeGreaterThan(0);
    },
    renderTestTimeout(),
  );

  it(
    "renders a batch in one process, each PDF as it renders alone",
    async () => {
      const definitions = cases.map(([, build]) => build());
      const [{ pdfs }, ...alone] = await Promise.all([
        renderPdfBatch(
          cases.map(([, build]) => build()),
          fonts,
          RENDER_TEST_LIMITS,
        ),
        ...definitions.map((definition) =>
          pdfmake.createPdf(withPdfFontFallbacks(definition)).getBuffer(),
        ),
      ]);
      expect(pdfs).toHaveLength(cases.length);
      pdfs.forEach((pdf, index) => {
        expect(stable(pdf)).toBe(stable(alone[index]!));
      });
    },
    renderTestTimeout(),
  );

  it("refuses a batch answer whose sizes do not add up", () => {
    const body = Buffer.from("aaabb");
    expect(splitBatch(body, 5, [3, 2], 2)?.map(String)).toEqual(["aaa", "bb"]);
    expect(splitBatch(body, 5, [3, 2], 3)).toBeNull();
    expect(splitBatch(body, 5, [3, 1], 2)).toBeNull();
    expect(splitBatch(body, 4, [3, 2], 2)).toBeNull();
    expect(splitBatch(body, 5, undefined, 2)).toBeNull();
  });

  it("retries a render the kernel killed, never one out of heap", () => {
    // Killed from outside (the container out of memory): may be another
    // process's doing, so the job is retried.
    const killed = unansweredRenderError("SIGKILL");
    expect(killed).not.toBeInstanceOf(PdfRenderLimitError);
    // V8 aborts the process past its heap ceiling: the same again.
    expect(unansweredRenderError("SIGABRT")).toBeInstanceOf(
      PdfRenderLimitError,
    );
    expect(unansweredRenderError(null)).toBeInstanceOf(PdfRenderLimitError);
  });
});

describe("a block that starts a new page", () => {
  const ctx = () => ({ links: new LinkRegistry() });
  const nodes = (blocks: Block[]) =>
    blocksToPdf(blocks, ctx()) as { pageBreak?: string }[];

  it("opens a page in the PDF, but never as the text's first block", () => {
    const [first, second, third] = nodes([
      { ...p("a", "Uno"), pageBreak: true },
      p("b", "Dos"),
      { ...p("c", "Anexo"), type: "heading", level: 1, pageBreak: true },
    ]);
    expect(first!.pageBreak).toBeUndefined();
    expect(second!.pageBreak).toBeUndefined();
    expect(third!.pageBreak).toBe("before");
  });
});

describe("an acta's annexes", () => {
  const annex: Block = {
    ...p("anx", "Anexo - Cuotas"),
    type: "heading",
    level: 1,
    annex: true,
  };

  it("open a page with the annex's own heading", () => {
    const nodes = blocksToPdf([p("a", "Uno"), annex], {
      links: new LinkRegistry(),
    }) as { pageBreak?: string; style?: string }[];
    expect(nodes[1]).toMatchObject({
      pageBreak: "before",
      style: "annexHeading",
    });
  });

  it("follow the closing of the PDF made to be signed", () => {
    const definition = buildDocumentPdf(
      {
        assembly,
        document: { ...meta, kind: "minutes" },
        body: {
          variant: "clean",
          source: "consolidated",
          blocks: [p("a", "Se levanta la sesión."), annex, p("t", "Tabla")],
        },
        generatedAt: new Date("2026-11-26T10:00:00Z"),
        signingClosing: {
          name: "Nombre Apellido",
          office: "Secretaría",
          formula: ACTA_CLOSING_FORMULA,
        },
      },
      "es",
    );
    const text = JSON.stringify(definition.content);
    const closing = text.indexOf("a fecha de la firma digital");
    expect(closing).toBeGreaterThan(text.indexOf("Se levanta la sesión."));
    expect(closing).toBeLessThan(text.indexOf("Anexo - Cuotas"));
    expect(text.indexOf("Nombre Apellido")).toBeLessThan(
      text.indexOf("Anexo - Cuotas"),
    );
  });
});

describe("the index a text opens with", () => {
  const heading = (id: string, text: string, level: number): Block => ({
    ...p(id, text),
    type: "heading",
    level,
  });
  const text = [
    p(
      "h1",
      "Aprobado en la 76.ª Asamblea General Ordinaria el 23 de noviembre de 2024.",
    ),
    heading("t1", "Título I", 1),
    heading("c1", "Capítulo I", 2),
    heading("a1", "Artículo 1", 3),
    p("x1", "Texto."),
    heading("a4", "Nivel cuatro", 4),
  ];
  const build = (kind: ExportDocumentMeta["kind"]) =>
    buildDocumentPdf(
      {
        assembly,
        document: { ...meta, kind },
        body: { variant: "clean", source: "consolidated", blocks: text },
        generatedAt: new Date("2026-11-26T10:00:00Z"),
      },
      "es",
    );
  const json = (kind: ExportDocumentMeta["kind"]) =>
    JSON.stringify(build(kind).content);

  it("lists levels 1 to 3 after the history lines, the text on a new page", () => {
    const out = json("regulation");
    expect(out).toContain('"toc"');
    expect(out.match(/"tocItem":\["index"\]|"tocItem":"index"/g)).toHaveLength(
      3,
    );
    // The history line comes before the index, the text after it.
    expect(out.indexOf("Aprobado en la 76.ª")).toBeLessThan(
      out.indexOf('"toc"'),
    );
    expect(out.indexOf('"toc"')).toBeLessThan(out.indexOf("Título I"));
  });

  it("is left out of a resolution", () => {
    expect(json("resolution")).not.toContain('"toc"');
  });

  it("stays in a signed budget, which closes as its presenter signs", () => {
    const out = JSON.stringify(
      buildDocumentPdf(
        {
          assembly,
          document: { ...meta, kind: "budget" },
          body: { variant: "clean", source: "consolidated", blocks: text },
          generatedAt: new Date("2026-11-26T10:00:00Z"),
          signingClosing: {
            name: "Nombre Apellido",
            office: null,
            formula: SIGNED_CLOSING_FORMULA,
          },
        },
        "es",
      ).content,
    );
    expect(out).toContain('"toc"');
    expect(out).toContain("Y por tanto firmo, a fecha de la firma digital.");
    expect(out).not.toContain("Para que conste");
    // A council or a sectorial signs under its own name: no office line.
    expect(out).toContain("Nombre Apellido");
    expect(out).not.toContain(" de la Coordinadora");
    expect(out.indexOf('"toc"')).toBeLessThan(out.indexOf("Y por tanto"));
  });

  it("prints a heading's text in its line, a formula's scripts raised", () => {
    const tocTexts = (blocks: Block[]) => {
      const found: unknown[] = [];
      JSON.stringify(
        buildDocumentPdf(
          {
            assembly,
            document: { ...meta, kind: "regulation" },
            body: { variant: "clean", source: "consolidated", blocks },
            generatedAt: new Date("2026-11-26T10:00:00Z"),
          },
          "es",
        ).content,
        (key, value: unknown) => {
          if (key === "tocText") found.push(value);
          return value;
        },
      );
      return found;
    };
    expect(
      tocTexts([
        {
          ...heading("t1", "Becas  y ayudas ", 1),
          marks: [
            { type: "link", from: 0, to: 5, href: "https://creup.es/becas" },
          ],
        },
        {
          ...heading("t2", "Energía E = mc^2 y c_t", 2),
          marks: [
            { type: "formula", from: 8, to: 16 },
            { type: "formula", from: 19, to: 22 },
            { type: "link", from: 0, to: 7, href: "https://creup.es" },
          ],
        },
      ]),
    ).toEqual([
      // No link number, no colour, no link: the line's own style.
      "Becas y ayudas",
      [
        { text: "Energía E = mc" },
        { text: "2", sup: true },
        { text: " y c" },
        { text: "t", sub: true },
      ],
    ]);
  });
});
