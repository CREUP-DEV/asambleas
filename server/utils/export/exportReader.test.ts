import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEvent, type H3Event } from "h3";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import type { Actor } from "../domain/actor";
import { testActor } from "../../testing/actor";
import { EXPORT_QUEUE_NAMES } from "./queue";

// Who polls and downloads an export (requireExportReader): its requester or
// whoever manages documents, and the two routes that read it refuse
// everyone else before anything else happens.
const requireActor = vi.hoisted(() => vi.fn());
const readExportMetadata = vi.hoisted(() => vi.fn());
const getExportQueue = vi.hoisted(() => vi.fn());
const recordExportDownload = vi.hoisted(() => vi.fn());

vi.mock("../../db", () => ({ db: {} }));
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));
vi.mock("../auth/rbac", () => ({
  getEffectivePermissions: vi.fn(),
  isAdmin: (name: string | null | undefined) => name === "Admin",
}));
vi.mock("../domain/actor", async (original) => ({
  ...(await original<typeof import("../domain/actor")>()),
  requireActor,
}));
vi.mock("./storage", async (original) => ({
  ...(await original<typeof import("./storage")>()),
  readExportMetadata,
}));
vi.mock("./queue", async (original) => ({
  ...(await original<typeof import("./queue")>()),
  getExportQueue,
}));
vi.mock("./audit", () => ({ recordExportDownload }));

const { requireExportReader } = await import("./storage");
const { default: statusHandler } =
  await import("../../api/exports/[jobId]/status.get");
const { default: downloadHandler } =
  await import("../../api/exports/[jobId]/download.get");

const REQUESTER = "r".repeat(32);
const JOB_ID = "job-0123456789";

const documentExport = {
  jobId: JOB_ID,
  queueName: EXPORT_QUEUE_NAMES.DOCUMENT_EXPORT,
  requestedBy: REQUESTER,
  status: "done",
};

function jobEvent(): H3Event {
  const req = new IncomingMessage(new Socket());
  req.method = "GET";
  req.url = `/api/exports/${JOB_ID}/status`;
  const event = createEvent(req, new ServerResponse(req));
  event.context.params = { jobId: JOB_ID };
  return event;
}

const requester = testActor({ id: REQUESTER });
const stranger = testActor();
const documentManager = testActor({
  permissions: [PERMISSION_KEYS.DOCUMENT_MANAGE],
});
const assemblyManager = testActor({
  permissions: [PERMISSION_KEYS.ASSEMBLY_MANAGE],
});
const admin = testActor({ role: SYSTEM_ROLES.ADMIN });

describe("requireExportReader", () => {
  it("lets the requester through without any key", () => {
    expect(() => requireExportReader(requester, documentExport)).not.toThrow();
  });

  it("lets through whoever manages documents, and an Admin", () => {
    expect(() =>
      requireExportReader(documentManager, documentExport),
    ).not.toThrow();
    expect(() => requireExportReader(admin, documentExport)).not.toThrow();
  });

  it("refuses anyone else, a manager of assemblies included", () => {
    for (const actor of [stranger, assemblyManager]) {
      expect(() => requireExportReader(actor, documentExport)).toThrow(
        expect.objectContaining({ statusCode: 403 }),
      );
    }
  });
});

describe("readExportMetadata", () => {
  const previousDir = process.env.EXPORT_STORAGE_DIR;
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "exports-"));
    process.env.EXPORT_STORAGE_DIR = dir;
  });

  afterEach(async () => {
    if (previousDir === undefined) delete process.env.EXPORT_STORAGE_DIR;
    else process.env.EXPORT_STORAGE_DIR = previousDir;
    await rm(dir, { recursive: true, force: true });
  });

  async function stored(queueName: string) {
    await writeFile(
      join(dir, `${JOB_ID}.json`),
      JSON.stringify({ ...documentExport, queueName }),
      "utf8",
    );
    const actual =
      await vi.importActual<typeof import("./storage")>("./storage");
    return actual.readExportMetadata(JOB_ID);
  }

  it("reads a document export", async () => {
    await expect(
      stored(EXPORT_QUEUE_NAMES.DOCUMENT_EXPORT),
    ).resolves.toMatchObject({ jobId: JOB_ID, requestedBy: REQUESTER });
  });

  // The assembly dossier's queue was removed (I18N-12): an export it left
  // behind answers as missing.
  it("answers 404 for an export of a retired queue", async () => {
    await expect(stored("assembly-export")).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});

describe.each([
  ["status", statusHandler],
  ["download", downloadHandler],
])("GET /api/exports/[jobId]/%s", (_name, handler) => {
  beforeEach(() => {
    requireActor.mockReset();
    readExportMetadata.mockReset();
    getExportQueue.mockReset();
    recordExportDownload.mockReset();
    readExportMetadata.mockResolvedValue(documentExport);
  });

  function as(actor: Actor) {
    requireActor.mockResolvedValue(actor);
  }

  it("refuses a caller who neither asked for it nor manages documents", async () => {
    as(assemblyManager);
    await expect(handler(jobEvent())).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(readExportMetadata).toHaveBeenCalledWith(JOB_ID);
    expect(getExportQueue).not.toHaveBeenCalled();
    expect(recordExportDownload).not.toHaveBeenCalled();
  });

  it("refuses an id that is not a job's before reading anything", async () => {
    as(requester);
    const event = jobEvent();
    event.context.params = { jobId: "../x" };
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 400 });
    expect(readExportMetadata).not.toHaveBeenCalled();
  });
});

describe("GET /api/exports/[jobId]/status", () => {
  it("answers the requester", async () => {
    requireActor.mockResolvedValue(requester);
    readExportMetadata.mockResolvedValue(documentExport);
    await expect(statusHandler(jobEvent())).resolves.toEqual({
      jobId: JOB_ID,
      status: "done",
    });
  });
});
