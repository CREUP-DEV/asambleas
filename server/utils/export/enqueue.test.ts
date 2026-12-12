import { beforeEach, describe, expect, it, vi } from "vitest";
import type { H3Event } from "h3";
import { AUDIT_ACTIONS } from "~~/shared/constants/activity";

// enqueueExport and the download record with the queue, the storage and
// the database stubbed.
const recordAudit = vi.fn(async () => "audit-id");
const send = vi.fn(async () => "job-id" as string | null);
const writeExportMetadata = vi.fn(async () => undefined);
const deleteExportMetadata = vi.fn(async () => undefined);
const readExportMetadata = vi.fn(
  async (_jobId: string): Promise<{ status: string }> => ({ status: "queued" }),
);
const tx = { tx: true };
const transaction = vi.fn(async (run: (inner: unknown) => Promise<unknown>) =>
  run(tx),
);

vi.mock("../../db", () => ({ db: { transaction } }));
vi.mock("../domain/audit", () => ({ recordAudit }));
vi.mock("../core/logger", () => ({ logError: vi.fn() }));
vi.mock("./queue", () => ({ getExportQueue: async () => ({ send }) }));
vi.mock("./storage", () => ({
  buildExportFilename: (parts: string[]) => `${parts.join("-")}.pdf`,
  deleteExportMetadata,
  getExportPdfPath: (jobId: string) => `/exports/${jobId}.pdf`,
  readExportMetadata,
  writeExportMetadata,
}));

const { enqueueExport, exportDedupeKey, resetExportDedupeForTests } =
  await import("./enqueue");
const { exportAuditTarget, recordExportDownload } = await import("./audit");
const { db } = await import("../../db");

const event = { context: {} } as H3Event;
const actor = { user: { id: "target" }, impersonation: { id: "imp1" } };

function documentExport(
  options: {
    justified?: boolean;
    variant?: "clean" | "annotated";
    locale?: "es" | "en";
    actor?: { user: { id: string }; impersonation?: { id: string } | null };
  } = {},
) {
  return enqueueExport({
    queueName: "document-export",
    data: {
      assemblyId: "asm1",
      documentId: "doc1",
      requestedBy: "target",
      locale: options.locale ?? "es",
      justified: options.justified ?? true,
      variant: options.variant ?? "annotated",
    },
    filenameParts: ["80-ago", "doc"],
    event,
    actor: options.actor ?? actor,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetExportDedupeForTests();
  send.mockResolvedValue("job-id");
  recordAudit.mockResolvedValue("audit-id");
  readExportMetadata.mockResolvedValue({ status: "queued" });
});

describe("exportAuditTarget", () => {
  it("names the document of a document export, else the assembly", () => {
    expect(exportAuditTarget({ assemblyId: "a", documentId: "d" })).toEqual({
      targetType: "document",
      targetId: "d",
    });
    expect(exportAuditTarget({ assemblyId: "a" })).toEqual({
      targetType: "assembly",
      targetId: "a",
    });
  });
});

describe("enqueueExport", () => {
  it("records the request with the job, in one transaction", async () => {
    const { jobId } = await documentExport();
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(recordAudit).toHaveBeenCalledWith(tx, {
      event,
      actor,
      action: AUDIT_ACTIONS.EXPORT_REQUEST,
      targetType: "document",
      targetId: "doc1",
      assemblyId: "asm1",
      after: {
        jobId,
        documentId: "doc1",
        variant: "annotated",
        locale: "es",
      },
    });
    // The impersonation travels with the job and its metadata.
    expect(send).toHaveBeenCalledWith(
      "document-export",
      expect.objectContaining({
        requestedBy: "target",
        impersonationId: "imp1",
      }),
      { id: jobId },
    );
    expect(writeExportMetadata).toHaveBeenCalledWith(
      expect.objectContaining({ jobId, impersonationId: "imp1" }),
    );
  });

  it("queues a request made without impersonation with none", async () => {
    await documentExport({ actor: { user: { id: "target" } } });
    expect(recordAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        targetType: "document",
        targetId: "doc1",
        after: expect.objectContaining({ documentId: "doc1" }),
      }),
    );
    expect(send).toHaveBeenCalledWith(
      "document-export",
      expect.objectContaining({ impersonationId: null }),
      expect.anything(),
    );
  });

  it("fails without a job when the queue refuses it", async () => {
    send.mockResolvedValueOnce(null);
    await expect(documentExport()).rejects.toMatchObject({ statusCode: 503 });
    expect(deleteExportMetadata).toHaveBeenCalledTimes(1);
  });

  it("queues nothing when the request cannot be recorded", async () => {
    recordAudit.mockRejectedValueOnce(new Error("db down"));
    await expect(documentExport()).rejects.toMatchObject({ statusCode: 503 });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("enqueueExport deduplication (INF-1)", () => {
  it("returns the same job while it waits in the queue, and audits both", async () => {
    const first = await documentExport();
    const second = await documentExport();
    expect(second.jobId).toBe(first.jobId);
    expect(send).toHaveBeenCalledTimes(1);
    expect(readExportMetadata).toHaveBeenCalledWith(first.jobId);
    expect(recordAudit).toHaveBeenCalledTimes(2);
    expect(recordAudit).toHaveBeenLastCalledWith(db, {
      event,
      actor,
      action: AUDIT_ACTIONS.EXPORT_REQUEST,
      targetType: "document",
      targetId: "doc1",
      assemblyId: "asm1",
      after: {
        jobId: first.jobId,
        documentId: "doc1",
        variant: "annotated",
        locale: "es",
        reused: true,
      },
    });
  });

  it("shares one job between two requests at the same moment", async () => {
    const [a, b] = await Promise.all([documentExport(), documentExport()]);
    expect(a.jobId).toBe(b.jobId);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(["processing", "done", "failed"])(
    "queues a new job once the first is %s",
    async (status) => {
      const first = await documentExport();
      readExportMetadata.mockResolvedValueOnce({ status });
      const second = await documentExport();
      expect(second.jobId).not.toBe(first.jobId);
      expect(send).toHaveBeenCalledTimes(2);
      // Later equal requests join the new job.
      const third = await documentExport();
      expect(third.jobId).toBe(second.jobId);
      expect(send).toHaveBeenCalledTimes(2);
    },
  );

  it("queues a new job when the first one's metadata is gone", async () => {
    const first = await documentExport();
    readExportMetadata.mockRejectedValueOnce(
      Object.assign(new Error("not found"), { statusCode: 404 }),
    );
    const second = await documentExport();
    expect(second.jobId).not.toBe(first.jobId);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("queues a new job after one that could not be queued", async () => {
    send.mockResolvedValueOnce(null);
    await expect(documentExport()).rejects.toMatchObject({ statusCode: 503 });
    await documentExport();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("never merges exports that differ in any render input", async () => {
    const ids = new Set<string>();
    for (const options of [
      {},
      { justified: false },
      { variant: "clean" as const },
      { locale: "en" as const },
      { actor: { user: { id: "target" }, impersonation: null } },
    ]) {
      ids.add((await documentExport(options)).jobId);
    }
    expect(ids.size).toBe(5);
    expect(send).toHaveBeenCalledTimes(5);
  });

  it("answers 503 and keeps the job when a reused request cannot be recorded", async () => {
    await documentExport();
    recordAudit.mockRejectedValueOnce(new Error("db down"));
    await expect(documentExport()).rejects.toMatchObject({ statusCode: 503 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(deleteExportMetadata).not.toHaveBeenCalled();
  });
});

describe("exportDedupeKey", () => {
  const base = {
    assemblyId: "asm1",
    documentId: "doc1",
    requestedBy: "u1",
    impersonationId: null as string | null,
    locale: "es" as const,
    justified: true,
    variant: "clean" as const,
  };

  it("does not depend on the order of the fields", () => {
    const reordered = {
      variant: base.variant,
      justified: base.justified,
      locale: base.locale,
      impersonationId: base.impersonationId,
      requestedBy: base.requestedBy,
      documentId: base.documentId,
      assemblyId: base.assemblyId,
    };
    expect(exportDedupeKey("document-export", reordered)).toBe(
      exportDedupeKey("document-export", base),
    );
  });

  it("changes with every field of the job", () => {
    const key = exportDedupeKey("document-export", base);
    const changed = [
      { assemblyId: "asm2" },
      { documentId: "doc2" },
      { requestedBy: "u2" },
      { impersonationId: "imp1" },
      { locale: "en" as const },
      { justified: false },
      { variant: "annotated" as const },
    ];
    for (const change of changed) {
      expect(
        exportDedupeKey("document-export", { ...base, ...change }),
      ).not.toBe(key);
    }
  });
});

describe("recordExportDownload", () => {
  it("records who downloaded whose export", async () => {
    await recordExportDownload(event, {
      jobId: "job1",
      assemblyId: "asm1",
      documentId: "doc1",
      variant: "clean",
      requestedBy: "u1",
    });
    expect(recordAudit).toHaveBeenCalledWith(db, {
      event,
      action: AUDIT_ACTIONS.EXPORT_DOWNLOAD,
      targetType: "document",
      targetId: "doc1",
      assemblyId: "asm1",
      after: { jobId: "job1", variant: "clean", requestedBy: "u1" },
    });
  });
});
