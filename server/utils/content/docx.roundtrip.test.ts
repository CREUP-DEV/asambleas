// DOCX import of the platform's own Word export (PLA-1): the Word file of a
// consolidated text is what a presenter downloads to prepare the next
// reform, so what it says of the text's pages comes back on import: its
// page breaks and its annexes, the first block's included.

import { describe, expect, it, vi } from "vitest";
import type { Block } from "../../../shared/types/content";
import { buildDocumentDocx } from "../export/docxWriter";
import {
  buildDocx,
  convertWith,
  DOCX_TEST_TIMEOUT,
  nextOwner,
  p,
} from "../../testing/docx";

// mammoth must only run in the converter process.
vi.mock("mammoth", () => {
  const forbidden = () => {
    throw new Error("mammoth ran in the server process");
  };
  return { default: { convertToHtml: forbidden, images: {} } };
});

const paragraph = (id: string, text: string, extra: Partial<Block> = {}) =>
  ({ id, type: "paragraph", text, marks: [], ...extra }) as Block;
const heading = (
  id: string,
  text: string,
  level: number,
  extra: Partial<Block> = {},
) => ({ id, type: "heading", level, text, marks: [], ...extra }) as Block;

const summary = (blocks: Block[]) =>
  blocks.map((block) => [
    block.type,
    block.level ?? null,
    block.text,
    block.pageBreak ? "page" : block.annex ? "annex" : null,
  ]);

async function roundTrip(
  blocks: Block[],
  lead?: { text: string; strong?: true }[],
): Promise<Block[]> {
  const data = await buildDocumentDocx({
    title: "Reglamento de prueba",
    assemblyLabel: "80.ª AGO",
    pageCount: "{page} de {total}",
    lead,
    blocks,
  });
  const result = await convertWith(data, {
    owner: nextOwner(),
    documentTitle: "Reglamento de prueba",
  });
  return result.blocks;
}

describe("the Word export read back", { timeout: DOCX_TEST_TIMEOUT }, () => {
  it("keeps its page breaks and its annexes", async () => {
    const blocks = await roundTrip([
      paragraph("p0", "Preámbulo."),
      heading("h1", "Título primero", 1),
      paragraph("p1", "Texto del título."),
      paragraph("p2", "Segunda parte.", { pageBreak: true }),
      // An annex whose title does not say «Anexo», and one of level 2.
      heading("a1", "Resumen de cuotas", 1, { annex: true }),
      paragraph("a1p", "Texto del anexo."),
      heading("a2", "Anexo II. Calendario", 2, { annex: true }),
      paragraph("a2p", "Texto del segundo anexo."),
    ]);
    expect(summary(blocks)).toEqual([
      ["paragraph", null, "Preámbulo.", null],
      ["heading", 1, "Título primero", null],
      ["paragraph", null, "Texto del título.", null],
      ["paragraph", null, "Segunda parte.", "page"],
      ["heading", 1, "Resumen de cuotas", "annex"],
      ["paragraph", null, "Texto del anexo.", null],
      ["heading", 1, "Anexo II. Calendario", "annex"],
      ["paragraph", null, "Texto del segundo anexo.", null],
    ]);
  });

  it("keeps an annex the text opens with, without an empty page", async () => {
    const blocks = await roundTrip([
      heading("a1", "Resumen de cuotas", 1, { annex: true }),
      paragraph("a1p", "Texto del anexo."),
    ]);
    expect(summary(blocks)).toEqual([
      ["heading", 1, "Resumen de cuotas", "annex"],
      ["paragraph", null, "Texto del anexo.", null],
    ]);
  });

  it("leaves out the lines the PDF prints under the title", async () => {
    const blocks = await roundTrip(
      [paragraph("p0", "Preámbulo.")],
      [
        { text: "Aprobado en la 80.ª AGO el 21 de noviembre de 2026." },
        { text: "Aprobado pendiente de conciliar E3.", strong: true },
      ],
    );
    expect(summary(blocks)).toEqual([["paragraph", null, "Preámbulo.", null]]);
  });

  it("reads a paragraph set to start on a new page in any Word file", async () => {
    const result = await convertWith(
      await buildDocx(
        p(null, "Uno.") +
          "<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Dos.</w:t></w:r></w:p>" +
          '<w:p><w:pPr><w:pageBreakBefore w:val="0"/></w:pPr><w:r><w:t>Tres.</w:t></w:r></w:p>',
      ),
      { owner: nextOwner() },
    );
    expect(summary(result.blocks)).toEqual([
      ["paragraph", null, "Uno.", null],
      ["paragraph", null, "Dos.", "page"],
      ["paragraph", null, "Tres.", null],
    ]);
  });
});
