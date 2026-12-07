import type { H3Event } from "h3";
import { beforeEach, describe, expect, it, vi } from "vitest";

// «Sincronizar ahora» with the assembly, the binding and the queue stubbed:
// what it audits, and how a request that could not be queued answers.

const actor = { user: { id: "secretaria" }, impersonation: null };
const assembly = { id: "a1", status: "convened" };
const config = vi.hoisted(() => ({ value: {} as object | null }));
const drive = { configured: true, bound: true };
const loadAssemblyDrive = vi.fn(async (_id: string) => ({ ...drive }));
const requestDriveSyncNow = vi.fn(async (_id: string) => true);
const recordAudit = vi.fn();

vi.mock("../../../../db", () => ({ db: {} }));
vi.mock("../../../../utils/domain/assemblyRoute", () => ({
  resolveAssemblyRoute: vi.fn(async () => ({ actor, assembly })),
}));
vi.mock("../../../../utils/domain/actor", () => ({ requireCan: vi.fn() }));
vi.mock("../../../../utils/domain/audit", () => ({ recordAudit }));
vi.mock("../../../../utils/drive/config", () => ({
  readDriveConfig: () => config.value,
}));
vi.mock("../../../../utils/drive/service", () => ({ loadAssemblyDrive }));
vi.mock("../../../../utils/drive/queue", () => ({ requestDriveSyncNow }));

const { default: handler } = await import("./sync.post");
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
  config.value = {};
  drive.bound = true;
  requestDriveSyncNow.mockReset();
  requestDriveSyncNow.mockResolvedValue(true);
  recordAudit.mockClear();
});

describe("POST /api/assemblies/[assembly]/drive/sync", () => {
  it("asks for a sync now and audits the request", async () => {
    await expect(handler(event)).resolves.toEqual(drive);
    expect(requestDriveSyncNow).toHaveBeenCalledWith("a1");
    expect(recordAudit).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        action: "drive.sync_request",
        targetId: "a1",
        assemblyId: "a1",
      }),
    );
  });

  it("answers 503 with no audit row when nothing could be queued", async () => {
    requestDriveSyncNow.mockResolvedValue(false);
    expect((await failure()).statusCode).toBe(503);
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it("answers an unbound assembly's status, with nothing queued nor audited", async () => {
    drive.bound = false;
    await expect(handler(event)).resolves.toMatchObject({ bound: false });
    expect(requestDriveSyncNow).not.toHaveBeenCalled();
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it("answers 409 drive_unconfigured without the server's Drive account", async () => {
    config.value = null;
    const error = await failure();
    expect(error.statusCode).toBe(409);
    expect(error.data).toEqual({ reason: "drive_unconfigured" });
    expect(requestDriveSyncNow).not.toHaveBeenCalled();
  });
});
