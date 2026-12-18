import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { H3Event } from "h3";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// GET /api/exports/[jobId]/download with the actor, the metadata and the
// audit stubbed and a real PDF on disk: the headers it has always sent
// (ARQ-43 pins them: moving them onto core/fileResponse.ts changed none).

const JOB_ID = "job-0123456789";
const REQUESTER = "r".repeat(32);

const state = vi.hoisted(() => ({ filePath: "" }));
const requireActor = vi.hoisted(() => vi.fn());
const recordExportDownload = vi.hoisted(() => vi.fn());
const sendStream = vi.hoisted(() => vi.fn(() => "streamed"));
const setResponseHeaders = vi.hoisted(() => vi.fn());

vi.mock("h3", async (importOriginal) => ({
  ...(await importOriginal<typeof import("h3")>()),
  getRouterParam: () => JOB_ID,
  sendStream,
  setResponseHeaders,
}));
vi.mock("../../../db", () => ({ db: {} }));
vi.mock("../../../utils/domain/actor", () => ({ requireActor }));
vi.mock("../../../utils/export/audit", () => ({ recordExportDownload }));
vi.mock("../../../utils/export/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/export/storage")>()),
  readExportMetadata: vi.fn(async () => ({
    jobId: JOB_ID,
    queueName: "document-export",
    requestedBy: REQUESTER,
    status: "done",
    filename: "acta-80-ago-2026.pdf",
    filePath: state.filePath,
  })),
}));

const { default: handler } = await import("./download.get");
// sendReadStream listens for the response's close to destroy the stream.
const event = {
  node: { res: { once: () => undefined } },
} as unknown as H3Event;

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "export-download-"));
  state.filePath = join(dir, `${JOB_ID}.pdf`);
  await writeFile(state.filePath, "%PDF-1.7");
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

beforeEach(() => {
  requireActor.mockReset();
  requireActor.mockResolvedValue({ user: { id: REQUESTER } });
  recordExportDownload.mockReset();
  sendStream.mockClear();
  setResponseHeaders.mockClear();
});

describe("GET /api/exports/[jobId]/download", () => {
  it("sends the PDF as an attachment under its stored name, nothing else", async () => {
    await expect(handler(event)).resolves.toBe("streamed");
    expect(recordExportDownload).toHaveBeenCalledOnce();
    // Recorded before the file goes out.
    expect(recordExportDownload.mock.invocationCallOrder[0]).toBeLessThan(
      sendStream.mock.invocationCallOrder[0]!,
    );
    expect(setResponseHeaders).toHaveBeenCalledOnce();
    expect(setResponseHeaders).toHaveBeenCalledWith(event, {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="acta-80-ago-2026.pdf"; filename*=UTF-8''acta-80-ago-2026.pdf`,
    });
    expect(sendStream).toHaveBeenCalledOnce();
  });
});
