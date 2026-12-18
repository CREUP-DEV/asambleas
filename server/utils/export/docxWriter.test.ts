import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import type { Block } from "../../../shared/types/content";
import { buildDocumentDocx } from "./docxWriter";
import { createTranslator } from "./labels";
import { pendingConciliationNotes } from "../../../shared/utils/content/pendingPassages";
import {
  documentLeadLines,
  pendingPassageNote,
  type ExportAssembly,
  type ExportDocumentMeta,
} from "./pdfBuilder";
import { loadAllExportLabels } from "../../testing/labels";

await loadAllExportLabels();

const cellBlock = (table: string, row: string, cell: string): Block => ({
  id: `${table}-${row}-${cell}`,
  type: "paragraph",
  text: `${table} ${row} ${cell}`,
  marks: [],
  cell: { table, row, cell: `${table}-${row}-${cell}` },
});

/** A table of two rows of two cells. */
const twoByTwo = (table: string): Block[] =>
  ["r1", "r2"].flatMap((row) =>
    ["c1", "c2"].map((cell) => cellBlock(table, row, cell)),
  );

describe("buildDocumentDocx", () => {
  it("reads its text as Spanish, whatever the export's language", async () => {
    const buffer = await buildDocumentDocx({
      title: "Presupuesto",
      assemblyLabel: "80.ª AGO",
      pageCount: "{page} de {total}",
      blocks: [
        { id: "p", type: "paragraph", text: "Texto", marks: [] } as Block,
      ],
    });
    const zip = await JSZip.loadAsync(buffer);
    const styles = await zip.file("word/styles.xml")!.async("string");
    expect(styles).toMatch(/<w:docDefaults>[^]*<w:lang w:val="es-ES"\/>/);
  });

  it("keeps consecutive tables apart with a paragraph", async () => {
    const buffer = await buildDocumentDocx({
      title: "Presupuesto",
      assemblyLabel: "80.ª AGO",
      pageCount: "{page} de {total}",
      blocks: [...twoByTwo("t1"), ...twoByTwo("t2")],
    });
    const zip = await JSZip.loadAsync(buffer);
    const xml = await zip.file("word/document.xml")!.async("string");
    expect(xml.match(/<w:tbl>/g)).toHaveLength(2);
    // Word would join two tables with nothing between them into one.
    const end = xml.indexOf("</w:tbl>");
    const between = xml.slice(end, xml.indexOf("<w:tbl>", end));
    expect(between).toMatch(/^<\/w:tbl>\s*<w:p(\/>|[\s>][^]*<\/w:p>)\s*$/);
  });

  it("keeps a table's width, place and cells' sides", async () => {
    const buffer = await buildDocumentDocx({
      title: "Presupuesto",
      assemblyLabel: "80.ª AGO",
      pageCount: "{page} de {total}",
      blocks: [
        {
          id: "sig",
          type: "paragraph",
          text: "Nombre Apellido",
          marks: [],
          cell: {
            table: "t",
            row: "r",
            cell: "c",
            borders: {
              top: "thick",
              right: "none",
              bottom: "none",
              left: "none",
            },
            tableWidth: 48,
            tableAlign: "center",
          },
        },
      ],
    });
    const zip = await JSZip.loadAsync(buffer);
    const xml = await zip.file("word/document.xml")!.async("string");
    // In fiftieths of a percent, as Word reads it back.
    expect(xml).toMatch(/<w:tblW w:type="pct" w:w="2400"\/>/);
    expect(xml).toMatch(/<w:jc w:val="center"\/>/);
    const borders = /<w:tcBorders>(.*?)<\/w:tcBorders>/.exec(xml)![1]!;
    expect(borders).toMatch(/<w:top w:val="single"[^>]*w:sz="12"/);
    expect(borders).toMatch(/<w:left w:val="none"/);

    const blue = await buildDocumentDocx({
      title: "Presupuesto",
      assemblyLabel: "80.ª AGO",
      pageCount: "{page} de {total}",
      blocks: [
        {
          id: "b",
          type: "paragraph",
          text: "Azul",
          marks: [],
          cell: { table: "t", row: "r", cell: "c", borderColor: "blue" },
        },
      ],
    });
    const blueXml = await (
      await JSZip.loadAsync(blue)
    )
      .file("word/document.xml")!
      .async("string");
    expect(/<w:tcBorders>(.*?)<\/w:tcBorders>/.exec(blueXml)![1]).toMatch(
      /<w:top w:val="single" w:color="163866"/,
    );
  });
});

describe("the lines under a text's title (PLA-5)", () => {
  const assembly: ExportAssembly = {
    label: "80.ª AGO",
    number: 80,
    type: "AGO",
    startDate: new Date("2026-11-18T09:00:00Z"),
    endDate: new Date("2026-11-22T14:00:00Z"),
    location: "León",
  };
  const meta: ExportDocumentMeta = {
    title: "Resolución sobre becas",
    reference: null,
    kind: "resolution",
    format: "structured",
    fileName: null,
    finalVote: {
      inFavor: 30,
      against: 2,
      abstentions: 1,
      blank: 0,
      invalid: 0,
      majority: "simple",
      result: "approved",
      method: "show_of_hands",
      unanimous: false,
      rejectionBase: null,
      recordedAt: new Date("2026-11-21T10:00:00Z"),
    },
  };
  const t = createTranslator("es");

  it("say how the text was approved when its approval line does not", () => {
    const lines = documentLeadLines(meta, assembly, 0, "es", t);
    expect(lines).toEqual([
      { text: expect.stringMatching(/^Aprobado en la 80\.ª AGO el /) },
    ]);
    expect(documentLeadLines(meta, assembly, 1, "es", t)).toEqual([]);
    expect(
      documentLeadLines(
        { ...meta, generated: "agreements_record" },
        assembly,
        0,
        "es",
        t,
      ),
    ).toEqual([]);
    expect(
      documentLeadLines({ ...meta, finalVote: null }, assembly, 0, "es", t),
    ).toEqual([]);
  });

  it("name the passages pending conciliation, also over a filled line", () => {
    const pending = {
      ...meta,
      pendingConciliation: [{ blockId: "b1", codes: ["E3", "E5"] }],
    };
    expect(documentLeadLines(pending, assembly, 1, "es", t)).toEqual([
      {
        text: "Aprobado pendiente de conciliar las enmiendas E3 y E5.",
        strong: true,
      },
    ]);
  });

  it("name the approved amendments the text could not apply", () => {
    const unapplied = {
      ...meta,
      pendingConciliation: [
        { blockId: null, codes: ["E7"], unapplied: true as const },
      ],
    };
    expect(documentLeadLines(unapplied, assembly, 1, "es", t)).toEqual([
      { text: "Aprobado pendiente de incorporar al texto E7.", strong: true },
    ]);
    const both = {
      ...meta,
      pendingConciliation: [
        { blockId: "b1", codes: ["E3", "E5"] },
        { blockId: null, codes: ["E7"], unapplied: true as const },
      ],
    };
    expect(documentLeadLines(both, assembly, 1, "es", t)).toEqual([
      {
        text: "Aprobado pendiente de conciliar las enmiendas E3 y E5. Aprobado pendiente de incorporar al texto E7.",
        strong: true,
      },
    ]);
    // No block carries a note for them: only the lead line says it.
    expect([
      ...pendingConciliationNotes(both, pendingPassageNote("es", t)),
    ]).toEqual([["b1", "Pendiente de conciliar E3 y E5"]]);
  });

  it("are written under the Word file's title", async () => {
    const buffer = await buildDocumentDocx({
      title: "Resolución sobre becas",
      assemblyLabel: "80.ª AGO",
      pageCount: "{page} de {total}",
      lead: [
        { text: "Aprobado en la 80.ª AGO por mayoría simple." },
        { text: "Aprobado pendiente de conciliar E3.", strong: true },
      ],
      blocks: [
        { id: "p", type: "paragraph", text: "Texto", marks: [] } as Block,
      ],
    });
    const zip = await JSZip.loadAsync(buffer);
    const xml = await zip.file("word/document.xml")!.async("string");
    const title = xml.indexOf("Resolución sobre becas");
    const vote = xml.indexOf("Aprobado en la 80.ª AGO por mayoría simple.");
    const pending = xml.indexOf("Aprobado pendiente de conciliar E3.");
    const text = xml.indexOf(">Texto<");
    expect(title).toBeGreaterThan(-1);
    expect(vote).toBeGreaterThan(title);
    expect(pending).toBeGreaterThan(vote);
    expect(text).toBeGreaterThan(pending);
    // The pending line in bold burgundy, as the PDF prints it.
    const run = xml.slice(xml.lastIndexOf("<w:r>", pending), pending);
    expect(run).toMatch(/<w:b\/>/);
    expect(run).toMatch(/<w:color w:val="792225"\/>/i);
  });
});
