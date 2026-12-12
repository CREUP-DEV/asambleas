import type { H3Event } from "h3";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The deletion with the assembly, the database and the copy in Drive
// stubbed: when a bound draft whose copy has not retired its documents is
// refused, read in the deletion's transaction once the assembly's row is
// locked, and that the sync it needs is asked for after the rollback.

const actor = { user: { id: "secretaria" }, impersonation: null };
const assembly = {
  id: "a1",
  status: "draft",
  number: 80,
  type: "AGO",
  startDate: new Date("2026-11-19T09:00:00Z"),
  location: "León",
  convocationFileUrl: null,
};
const resolveAssemblyRoute = vi.fn(async () => ({ actor, assembly }));
/** What happened, in order: the row's lock, the copy's check, the rest. */
const steps: string[] = [];
const driveRetractionPending = vi.fn(
  async (_id: string, _executor: unknown) => false,
);
const requestDriveSyncNow = vi.fn(async (_id: string) => true);
const removeAssemblyPackages = vi.fn();
/** What the assembly's documents leave on disk, read before the cascade. */
const files = [
  {
    fileUrls: ["/api/uploads/documents/a.pdf", "/api/uploads/documents/b.pdf"],
    images: [{ id: "i1", mimeType: "image/png" }],
    signing: { prepared: "p.pdf", signed: "s.pdf" },
  },
];
const assemblyDocumentFiles = vi.fn(async (_executor: unknown, _id: string) => {
  steps.push("files");
  return files;
});
const removeStoredPdf = vi.fn(async (url: string) => {
  steps.push(`pdf:${url}`);
});
const removeImageFiles = vi.fn(async () => {
  steps.push("images");
});
const removeAllSigningFiles = vi.fn(async () => {
  steps.push("signing");
});
/** The convocatorias it replaced, kept on disk until now (UXS-15). */
const previousConvocationFiles = vi.fn(
  async (_executor: unknown, _id: string) => {
    steps.push("convocations");
    return ["/api/uploads/convocations/old.pdf"];
  },
);
const removeConvocationPdf = vi.fn(async (url: string | null) => {
  if (url) steps.push(`convocation:${url}`);
});

/** A statement whose every step answers itself, and `rows` once awaited. */
function chain(rows: () => unknown[]): unknown {
  const statement: Record<string, unknown> = {};
  for (const name of ["from", "where", "orderBy", "limit", "returning"]) {
    statement[name] = () => statement;
  }
  statement.for = (strength: string) => {
    lockSteps.push(strength);
    return statement;
  };
  statement.then = (resolve: (rows: unknown[]) => unknown) => resolve(rows());
  return statement;
}
/** The row locks taken, as `for` names them. */
const lockSteps: string[] = [];

const tx = {
  select: () => chain(() => []),
  delete: () => chain(() => [{ id: "a1" }]),
};
const transaction = vi.fn(
  async (run: (executor: unknown) => Promise<unknown>) => {
    steps.push("begin");
    try {
      const result = await run(tx);
      steps.push("commit");
      return result;
    } catch (error) {
      steps.push("rollback");
      throw error;
    }
  },
);

vi.mock("../../../db", () => ({
  db: { select: () => chain(() => []), transaction },
}));
vi.mock("../../../utils/domain/assemblyRoute", () => ({
  resolveAssemblyRoute,
}));
vi.mock("../../../utils/domain/actor", () => ({ requireCan: vi.fn() }));
vi.mock("../../../utils/domain/assemblies", () => ({
  throwAssemblyMutationError: (_action: string, error: unknown) => {
    throw error;
  },
}));
vi.mock("../../../utils/domain/audit", () => ({ recordAudit: vi.fn() }));
vi.mock("../../../utils/domain/events", () => ({
  recordEvent: vi.fn(async () => {
    steps.push("event");
  }),
}));
vi.mock("../../../utils/domain/convocation", () => ({
  previousConvocationFiles,
  removeConvocationPdf,
}));
vi.mock("../../../utils/seating/images", () => ({
  removeSeatingPlanImages: vi.fn(),
}));
vi.mock("../../../utils/export/package/storage", () => ({
  removeAssemblyPackages,
}));
vi.mock("../../../utils/drive/service", () => ({ driveRetractionPending }));
vi.mock("../../../utils/drive/queue", () => ({ requestDriveSyncNow }));
vi.mock("../../../utils/domain/documents", () => ({
  assemblyDocumentFiles,
  removeStoredPdf,
}));
vi.mock("../../../utils/domain/documentImages", () => ({ removeImageFiles }));
vi.mock("../../../utils/domain/agreementsSignedFile", () => ({
  removeAllSigningFiles,
}));

const { default: handler } = await import("./index.delete");
const event = {} as H3Event;

async function failure(): Promise<{ statusCode?: number; data?: unknown }> {
  try {
    await handler(event);
  } catch (error) {
    return error as { statusCode?: number; data?: unknown };
  }
  throw new Error("the handler did not fail");
}

/** The copy's check answers `pending`. */
function pendingIs(pending: boolean): void {
  driveRetractionPending.mockImplementation(async () => {
    steps.push(`lock:${lockSteps.join(",")}`, "pending");
    return pending;
  });
}

beforeEach(() => {
  assembly.status = "draft";
  steps.length = 0;
  lockSteps.length = 0;
  pendingIs(false);
  requestDriveSyncNow.mockReset();
  requestDriveSyncNow.mockImplementation(async () => {
    steps.push("request");
    return true;
  });
  transaction.mockClear();
  removeAssemblyPackages.mockClear();
  assemblyDocumentFiles.mockClear();
  removeStoredPdf.mockClear();
  removeImageFiles.mockClear();
  removeAllSigningFiles.mockClear();
  previousConvocationFiles.mockClear();
  removeConvocationPdf.mockClear();
});

/** Nothing was read for the disk, nor removed from it. */
function expectNoFilesTouched(): void {
  expect(assemblyDocumentFiles).not.toHaveBeenCalled();
  expect(removeStoredPdf).not.toHaveBeenCalled();
  expect(removeImageFiles).not.toHaveBeenCalled();
  expect(removeAllSigningFiles).not.toHaveBeenCalled();
  expect(removeConvocationPdf).not.toHaveBeenCalled();
  expect(steps).not.toContain("files");
}

describe("DELETE /api/assemblies/[assembly]", () => {
  it("deletes a draft whose copy has nothing left to retire, asking Drive for nothing", async () => {
    await expect(handler(event)).resolves.toEqual({ success: true });
    expect(driveRetractionPending).toHaveBeenCalledWith("a1", tx);
    expect(requestDriveSyncNow).not.toHaveBeenCalled();
    expect(transaction).toHaveBeenCalledTimes(1);
    // The row locked, then the copy read, then the deletion itself; the
    // documents' files read before the cascade, removed after the commit.
    expect(steps).toEqual([
      "begin",
      "lock:update",
      "pending",
      "event",
      "files",
      "convocations",
      "commit",
      "convocation:/api/uploads/convocations/old.pdf",
      "pdf:/api/uploads/documents/a.pdf",
      "pdf:/api/uploads/documents/b.pdf",
      "images",
      "signing",
    ]);
    expect(removeAssemblyPackages).toHaveBeenCalledWith("a1");
    expect(assemblyDocumentFiles).toHaveBeenCalledWith(tx, "a1");
    expect(removeImageFiles).toHaveBeenCalledWith(files[0]!.images);
    expect(removeAllSigningFiles).toHaveBeenCalledWith([files[0]!.signing]);
  });

  it("refuses an assembly that is not a draft before reading its copy", async () => {
    assembly.status = "convened";
    expect((await failure()).statusCode).toBe(409);
    expect(driveRetractionPending).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it("asks for the retraction once the transaction rolled back, and refuses with drive_copy_pending", async () => {
    pendingIs(true);
    const error = await failure();
    expect(error.statusCode).toBe(409);
    expect(error.data).toEqual({ reason: "drive_copy_pending" });
    expect(requestDriveSyncNow).toHaveBeenCalledWith("a1");
    expect(steps).toEqual([
      "begin",
      "lock:update",
      "pending",
      "rollback",
      "request",
    ]);
    expect(removeAssemblyPackages).not.toHaveBeenCalled();
    expectNoFilesTouched();
  });

  it("answers 503, never saying the sync was asked for, when it could not be queued", async () => {
    pendingIs(true);
    requestDriveSyncNow.mockResolvedValue(false);
    const error = await failure();
    expect(error.statusCode).toBe(503);
    expect(error.data).not.toEqual({ reason: "drive_copy_pending" });
    expect(steps).not.toContain("event");
    expect(removeAssemblyPackages).not.toHaveBeenCalled();
    expectNoFilesTouched();
  });
});
