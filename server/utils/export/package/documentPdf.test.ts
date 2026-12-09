import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { create as createFont } from "fontkit";
import { describe, expect, it, vi } from "vitest";
import type { Block } from "../../../../shared/types/content";
import { BRAND_FILES, type ExportBrand } from "../brand";
import {
  cleanDocumentPageKey,
  signedClosingVersion,
  type CleanDocumentSource,
} from "../pageKeys";
import type { ExportAssembly } from "../pdfBuilder";
import { cleanDocumentDefinition, cleanDocumentMeta } from "./documentPdf";
import { loadAllExportLabels } from "../../../testing/labels";

await loadAllExportLabels();

/**
 * The clean PDF the web's «pág. N» marks are read from, against the PDF a
 * signing stands for (PLA-3): the acta de acuerdos is laid out as its own
 * export, and a text whose signed PDF adds the closing before its annexes
 * gets no marks for them. No database: the text comes from the mock.
 */

vi.mock("../../../db", () => ({ db: {} }));
vi.mock("../../domain/agreementsSignedFile", () => ({
  isSignedDocument: () => false,
  loadSignedRecordFile: async () => null,
}));

const blocks: Block[] = [
  { id: "h1", type: "heading", level: 1, text: "Título", marks: [] },
  { id: "p1", type: "paragraph", text: "Texto.", marks: [] },
  {
    id: "a1",
    type: "heading",
    level: 1,
    text: "Anexo I",
    marks: [],
    annex: true,
  },
  { id: "a1p", type: "paragraph", text: "Texto del anexo.", marks: [] },
];

vi.mock("../../domain/documents", () => ({
  assemblySettings: () => ({ denominator: "valid_votes" }),
}));
vi.mock("../buildData", () => ({
  loadVersionBlocks: async (ids: string[]) => new Map([[ids[0], blocks]]),
  loadExportImages: async () => ({}),
}));

const FONTS_DIR = resolve(__dirname, "../../../assets/fonts");
const ASSETS_DIR = resolve(__dirname, "../../../assets");
const brand: ExportBrand = {
  creupLogoPng: readFileSync(resolve(ASSETS_DIR, BRAND_FILES.creupLogo)),
  esuLogoPng: readFileSync(resolve(ASSETS_DIR, BRAND_FILES.esuLogo)),
  labelFont: createFont(readFileSync(resolve(FONTS_DIR, "Raleway-Bold.woff"))),
};

const assembly: ExportAssembly = {
  label: "80.ª AGO",
  number: 80,
  type: "AGO",
  startDate: new Date("2026-11-20T09:00:00Z"),
  endDate: new Date("2026-11-22T14:00:00Z"),
  location: "Universidad de Murcia",
};

const document: CleanDocumentSource = {
  id: "doc1",
  title: "Presupuesto",
  reference: null,
  kind: "budget",
  format: "structured",
  proponent: null,
  finalVote: null,
  pendingConciliation: [],
  baseVersionId: "v-base",
  consolidatedVersionId: null,
  generated: null,
};

describe("signedClosingVersion", () => {
  it("names the text in force of a signed document", () => {
    expect(signedClosingVersion(document, true)).toBe("base");
    expect(
      signedClosingVersion({ ...document, consolidatedVersionId: "v2" }, true),
    ).toBe("consolidated");
  });

  it("is null without a signed PDF, or for the acta de acuerdos", () => {
    expect(signedClosingVersion(document, false)).toBeNull();
    expect(
      signedClosingVersion(
        { ...document, generated: "agreements_record" },
        true,
      ),
    ).toBeNull();
  });
});

describe("cleanDocumentPageKey", () => {
  it("changes when a signed PDF with a closing stands for the text", () => {
    const key = (source: CleanDocumentSource) =>
      cleanDocumentPageKey(assembly, source, "base", "es")!.key;
    expect(key({ ...document, signedVersion: "base" })).not.toBe(key(document));
    expect(key({ ...document, signedVersion: "consolidated" })).toBe(
      key(document),
    );
  });
});

describe("cleanDocumentDefinition", () => {
  it("leaves out the annexes' marks of the text a signed PDF stands for", async () => {
    const plain = await cleanDocumentDefinition(
      assembly,
      document,
      "base",
      "es",
      brand,
    );
    expect(plain.order).toEqual(["h1", "p1", "a1", "a1p"]);
    const signed = await cleanDocumentDefinition(
      assembly,
      { ...document, signedVersion: "base" },
      "base",
      "es",
      brand,
    );
    expect(signed.order).toEqual(["h1", "p1"]);
    // The same PDF: only the marks it gives the web change.
    expect(JSON.stringify(signed.definition.content)).toBe(
      JSON.stringify(plain.definition.content),
    );
  });

  it("lays the acta de acuerdos out as its own export", () => {
    expect(
      cleanDocumentMeta(
        { ...document, generated: "agreements_record" },
        "consolidated",
      ).generated,
    ).toBe("agreements_record");
    expect(cleanDocumentMeta(document, "base").generated).toBeNull();
  });
});
