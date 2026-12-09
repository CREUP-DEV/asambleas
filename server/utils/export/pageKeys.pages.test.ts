import { describe, expect, it, vi } from "vitest";
import {
  cleanDocumentPageKey,
  loadDocumentPages,
  PAGE_MAP_LOCALE,
  pageSource,
} from "./pageKeys";
import { loadAllExportLabels } from "../../testing/labels";

await loadAllExportLabels();

/**
 * The pages served to a reader say when they stop before the annexes: the
 * text a signed PDF with its signing's closing stands for (PLA-3), whose
 * annexes that closing may move a page on. No database: the stored maps
 * and the document's signed PDF come from the mocks.
 */

const state = vi.hoisted(() => ({
  signed: false,
  rows: [] as unknown[],
}));

vi.mock("../../db", () => ({
  db: {
    select: () => ({
      from: () => ({ where: async () => state.rows }),
    }),
  },
}));
vi.mock("../domain/agreementsSignedFile", () => ({
  isSignedDocument: (document: { signed?: boolean }) =>
    document.signed === true,
  loadSignedRecordFile: async () => (state.signed ? { fileUrl: "x" } : null),
}));
vi.mock("../domain/documents", () => ({
  assemblySettings: () => ({ denominator: "valid_votes" }),
}));
vi.mock("./buildData", () => ({
  toExportAssembly: (row: { number: number; type: string }) => ({
    label: `${row.number}.ª ${row.type}`,
    number: row.number,
    type: row.type,
  }),
  toExportVote: () => null,
  loadVotes: async () => new Map(),
  loadPendingConciliation: async () => new Map(),
}));
vi.mock("./queue", () => ({
  DOCUMENT_PAGES_QUEUE_NAME: "document-pages",
  getExportQueue: async () => ({ send: async () => "job" }),
}));

type Rows = Parameters<typeof loadDocumentPages>;

const assembly = {
  id: "asm1",
  number: 80,
  type: "AGO",
  status: "convened",
  startDate: new Date("2026-11-20T09:00:00Z"),
  endDate: new Date("2026-11-22T14:00:00Z"),
  location: "Universidad de Murcia",
} as unknown as Rows[0];

const document = {
  id: "doc1",
  status: "published",
  format: "structured",
  title: "Presupuesto",
  reference: null,
  kind: "budget",
  generated: null,
  signed: true,
  voted: false,
  finalVoteId: null,
  baseVersionId: "v-base",
  consolidatedVersionId: null,
} as unknown as Rows[1];

/** The stored map, under the key the text has now. */
async function storedMap() {
  const source = (await pageSource(assembly, document))!;
  const target = cleanDocumentPageKey(
    source.assembly,
    source.document,
    "base",
    PAGE_MAP_LOCALE,
  )!;
  state.rows = [
    {
      versionId: target.versionId,
      locale: PAGE_MAP_LOCALE,
      layoutKey: target.key,
      totalPages: 3,
      starts: [{ blockId: "p1", page: 1, inside: false }],
    },
  ];
}

describe("loadDocumentPages", () => {
  it("marks the map of a text a signed PDF with a closing stands for", async () => {
    state.signed = true;
    await storedMap();
    const pages = await loadDocumentPages(assembly, document);
    expect(pages.base).toMatchObject({ total: 3, annexesUnmapped: true });
  });

  it("leaves it out for a text without one", async () => {
    state.signed = false;
    await storedMap();
    const pages = await loadDocumentPages(assembly, document);
    expect(pages.base).toMatchObject({ total: 3 });
    expect(pages.base).not.toHaveProperty("annexesUnmapped");
  });
});
