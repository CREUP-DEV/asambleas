import type { H3Event } from "h3";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The deletion with the assembly, the database and the copy in Drive
// stubbed: when a bound draft whose copy has not retired its documents is
// refused, and that the sync it needs is asked for first.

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
const driveRetractionPending = vi.fn(async (_id: string) => false);
const requestDriveSyncNow = vi.fn(async (_id: string) => true);
const transaction = vi.fn(async () => {});
const removeAssemblyPackages = vi.fn();

/** A select whose every step answers itself, and no rows once awaited. */
function noRows(): unknown {
  const chain: Record<string, unknown> = {};
  for (const name of ["from", "where"]) chain[name] = () => chain;
  chain.then = (resolve: (rows: unknown[]) => unknown) => resolve([]);
  return chain;
}

vi.mock("../../../db", () => ({
  db: { select: () => noRows(), transaction },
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
vi.mock("../../../utils/domain/events", () => ({ recordEvent: vi.fn() }));
vi.mock("../../../utils/domain/convocation", () => ({
  removeConvocationPdf: vi.fn(),
}));
vi.mock("../../../utils/seating/images", () => ({
  removeSeatingPlanImages: vi.fn(),
}));
vi.mock("../../../utils/export/package/storage", () => ({
  removeAssemblyPackages,
}));
vi.mock("../../../utils/drive/service", () => ({ driveRetractionPending }));
vi.mock("../../../utils/drive/queue", () => ({ requestDriveSyncNow }));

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

beforeEach(() => {
  assembly.status = "draft";
  driveRetractionPending.mockReset();
  driveRetractionPending.mockResolvedValue(false);
  requestDriveSyncNow.mockReset();
  requestDriveSyncNow.mockResolvedValue(true);
  transaction.mockClear();
  removeAssemblyPackages.mockClear();
});

describe("DELETE /api/assemblies/[assembly]", () => {
  it("deletes a draft whose copy has nothing left to retire, asking Drive for nothing", async () => {
    await expect(handler(event)).resolves.toEqual({ success: true });
    expect(driveRetractionPending).toHaveBeenCalledWith("a1");
    expect(requestDriveSyncNow).not.toHaveBeenCalled();
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(removeAssemblyPackages).toHaveBeenCalledWith("a1");
  });

  it("refuses an assembly that is not a draft before reading its copy", async () => {
    assembly.status = "convened";
    expect((await failure()).statusCode).toBe(409);
    expect(driveRetractionPending).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it("asks for the retraction now and refuses with drive_copy_pending while it has not run", async () => {
    driveRetractionPending.mockResolvedValue(true);
    const error = await failure();
    expect(error.statusCode).toBe(409);
    expect(error.data).toEqual({ reason: "drive_copy_pending" });
    expect(requestDriveSyncNow).toHaveBeenCalledWith("a1");
    expect(transaction).not.toHaveBeenCalled();
  });

  it("answers 503, never saying the sync was asked for, when it could not be queued", async () => {
    driveRetractionPending.mockResolvedValue(true);
    requestDriveSyncNow.mockResolvedValue(false);
    const error = await failure();
    expect(error.statusCode).toBe(503);
    expect(error.data).not.toEqual({ reason: "drive_copy_pending" });
    expect(transaction).not.toHaveBeenCalled();
  });
});
