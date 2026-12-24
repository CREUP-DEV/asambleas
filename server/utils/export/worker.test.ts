import { beforeEach, expect, it, vi } from "vitest";
import type { Job, PgBoss } from "pg-boss";

// The document export's worker over an export another attempt had already
// written, with the storage and the render stubbed.
const storage = vi.hoisted(() => ({
  assertExportFileExists: vi.fn(),
  getExportMetadataDir: vi.fn(),
  patchExportMetadata: vi.fn(async () => undefined),
  readExportMetadata: vi.fn(),
}));
const buildDocumentExportData = vi.hoisted(() => vi.fn());

vi.mock("./storage", () => storage);
vi.mock("./buildData", () => ({ buildDocumentExportData }));
vi.mock("./labels", () => ({ loadExportLabels: vi.fn() }));
vi.mock("./pdfRender", () => ({
  PdfRenderLimitError: class extends Error {},
  renderPdf: vi.fn(),
}));
vi.mock("./package/service", () => ({
  packageBuildEnded: vi.fn(),
  packageBuildProgress: vi.fn(),
  packageBuildStarted: vi.fn(),
  packageKey: vi.fn(),
}));
vi.mock("./package/storage", () => ({ sweepAllPackageDirs: vi.fn() }));
vi.mock("../core/logger", () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}));

const { EXPORT_QUEUE_NAMES } = await import("./queue");
const { registerExportJobs } = await import("./worker");

type Handler = (jobs: Job<unknown>[]) => Promise<void>;

async function exportHandler(): Promise<Handler> {
  const handlers = new Map<string, Handler>();
  await registerExportJobs({
    work: async (name: string, _options: object, handler: Handler) => {
      handlers.set(name, handler);
    },
  } as unknown as PgBoss);
  return handlers.get(EXPORT_QUEUE_NAMES.DOCUMENT_EXPORT)!;
}

const retried = {
  id: "job-1",
  name: EXPORT_QUEUE_NAMES.DOCUMENT_EXPORT,
  retryCount: 1,
  data: {
    assemblyId: "a1",
    requestedBy: "u1",
    locale: "es",
    documentId: "d1",
    variant: "clean",
  },
} as unknown as Job<unknown>;

beforeEach(() => {
  storage.patchExportMetadata.mockClear();
  storage.readExportMetadata.mockResolvedValue({
    status: "done",
    filePath: "job-1.pdf",
  });
});

it("does not render again over an export already written, unless its file is gone", async () => {
  const handler = await exportHandler();
  storage.assertExportFileExists.mockResolvedValueOnce(undefined);
  await handler([retried]);
  expect(storage.patchExportMetadata).not.toHaveBeenCalled();

  storage.assertExportFileExists.mockRejectedValueOnce(new Error("gone"));
  buildDocumentExportData.mockRejectedValueOnce(new Error("stop here"));
  await expect(handler([retried])).rejects.toThrow("stop here");
  expect(storage.patchExportMetadata).toHaveBeenCalledWith("job-1", {
    status: "processing",
    error: undefined,
  });
});
