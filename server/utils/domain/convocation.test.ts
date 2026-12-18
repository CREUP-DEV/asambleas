import { beforeEach, describe, expect, it, vi } from "vitest";

// The signed convocatorias an assembly had before its current one (UXS-15),
// read from what `convocation_uploaded` recorded, less those deleted since
// (`convocation_version_deleted`), with the database stubbed.

const state = vi.hoisted(() => ({
  rows: [] as { payload: Record<string, unknown>; createdAt: Date }[],
  deleted: [] as { fileUrl: string | null }[],
  replaced: [] as { assemblyId: string; status: string; fileName: string }[],
  currentUrl: null as string | null,
}));

vi.mock("../../db", () => {
  // Each read ends where its query does: the versions at orderBy, the
  // deleted ones at where, the file route's lookup at limit.
  function select(fields: Record<string, unknown>) {
    const chain: Record<string, unknown> = {};
    for (const name of ["from", "innerJoin"]) chain[name] = () => chain;
    chain.where = () =>
      "payload" in fields || "assemblyId" in fields
        ? chain
        : Promise.resolve(state.deleted);
    chain.orderBy = async () => state.rows;
    chain.limit = async () => state.replaced;
    return chain;
  }
  const db = {
    select,
    transaction: async (work: (tx: unknown) => Promise<unknown>) =>
      work({ select }),
  };
  return { db };
});

vi.mock("./documents", async () => ({
  PDF_URL_PREFIX: "/api/uploads/documents/",
  STORED_PDF_NAME: (
    await vi.importActual<typeof import("../core/uploadPaths")>(
      "../core/uploadPaths",
    )
  ).STORED_PDF_NAME,
  removeStoredPdf: vi.fn(),
  storePdf: vi.fn(),
}));
vi.mock("./events", () => ({ recordEvent: vi.fn() }));
vi.mock("./agendaWrites", () => ({
  lockAssembly: vi.fn(async () => ({ convocationFileUrl: state.currentUrl })),
}));

const {
  deleteConvocationVersion,
  findReplacedConvocation,
  loadConvocationVersions,
  replacedConvocation,
} = await import("./convocation");
const { removeStoredPdf } = await import("./documents");
const { recordEvent } = await import("./events");
const { db } = await import("../../db");

const OLD =
  "/api/uploads/convocations/0f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b.pdf";
const OLDER =
  "/api/uploads/convocations/1a2b3c4d-5e6f-4a7b-9c8d-0e1f2a3b4c5d.pdf";

beforeEach(() => {
  state.rows = [];
  state.deleted = [];
  state.replaced = [];
  state.currentUrl = null;
  vi.mocked(removeStoredPdf).mockClear();
  vi.mocked(recordEvent).mockClear();
});

describe("replacedConvocation", () => {
  const replacedAt = new Date("2026-12-14T10:00:00Z");

  it("reads the version a replacement names", () => {
    expect(
      replacedConvocation(
        {
          fileName: "nueva.pdf",
          replaced: true,
          previousFileUrl: OLD,
          previousFileName: "convocatoria.pdf",
          previousUploadedAt: "2026-11-01T09:00:00.000Z",
        },
        replacedAt,
      ),
    ).toEqual({
      url: OLD,
      name: "convocatoria.pdf",
      uploadedAt: "2026-11-01T09:00:00.000Z",
      replacedAt: "2026-12-14T10:00:00.000Z",
    });
  });

  it("names it by its stored name and leaves out a date it lacks", () => {
    expect(
      replacedConvocation(
        {
          previousFileUrl: OLD,
          previousFileName: null,
          previousUploadedAt: null,
        },
        replacedAt,
      ),
    ).toEqual({
      url: OLD,
      name: "0f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b.pdf",
      uploadedAt: null,
      replacedAt: "2026-12-14T10:00:00.000Z",
    });
  });

  it("is null for a first upload or a url that is not a convocatoria's", () => {
    expect(
      replacedConvocation({ fileName: "a.pdf", replaced: false }, replacedAt),
    ).toBeNull();
    expect(replacedConvocation(null, replacedAt)).toBeNull();
    for (const url of [
      "/api/uploads/documents/0f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b.pdf",
      "/api/uploads/convocations/../x.pdf",
      42,
    ]) {
      expect(
        replacedConvocation({ previousFileUrl: url }, replacedAt),
      ).toBeNull();
    }
  });
});

describe("loadConvocationVersions", () => {
  it("lists each replaced one once, in the order read (the last replaced first)", async () => {
    state.rows = [
      {
        payload: { previousFileUrl: OLD, previousFileName: "v2.pdf" },
        createdAt: new Date("2026-12-14T10:00:00Z"),
      },
      {
        payload: { previousFileUrl: "/api/uploads/documents/x.pdf" },
        createdAt: new Date("2026-12-13T10:00:00Z"),
      },
      {
        payload: { previousFileUrl: OLDER, previousFileName: "v1.pdf" },
        createdAt: new Date("2026-12-12T10:00:00Z"),
      },
      {
        payload: { previousFileUrl: OLD, previousFileName: "again.pdf" },
        createdAt: new Date("2026-12-11T10:00:00Z"),
      },
    ];
    const versions = await loadConvocationVersions(db, "a1");
    expect(versions.map((version) => version.name)).toEqual([
      "v2.pdf",
      "v1.pdf",
    ]);
  });

  it("leaves out a version deleted since", async () => {
    state.rows = [
      {
        payload: { previousFileUrl: OLD, previousFileName: "v2.pdf" },
        createdAt: new Date("2026-12-14T10:00:00Z"),
      },
      {
        payload: { previousFileUrl: OLDER, previousFileName: "v1.pdf" },
        createdAt: new Date("2026-12-12T10:00:00Z"),
      },
    ];
    state.deleted = [{ fileUrl: OLDER }];
    const versions = await loadConvocationVersions(db, "a1");
    expect(versions.map((version) => version.name)).toEqual(["v2.pdf"]);
  });
});

describe("deleteConvocationVersion", () => {
  const actor = {} as Parameters<typeof deleteConvocationVersion>[0];
  const assembly = { id: "a1" } as Parameters<
    typeof deleteConvocationVersion
  >[1];
  const name = OLDER.split("/").pop()!;

  it("records the deletion and removes the file once committed", async () => {
    state.rows = [
      {
        payload: {
          previousFileUrl: OLDER,
          previousFileName: "v1.pdf",
          previousUploadedAt: "2026-11-01T09:00:00.000Z",
        },
        createdAt: new Date("2026-12-12T10:00:00Z"),
      },
    ];
    await deleteConvocationVersion(actor, assembly, name);
    expect(recordEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: "convocation_version_deleted",
        assemblyId: "a1",
        payload: {
          fileName: "v1.pdf",
          fileUrl: OLDER,
          uploadedAt: "2026-11-01T09:00:00.000Z",
          replacedAt: "2026-12-12T10:00:00.000Z",
        },
      }),
    );
    expect(removeStoredPdf).toHaveBeenCalledWith(
      `/api/uploads/documents/${name}`,
    );
  });

  it("answers 404 to a version already deleted, or never listed", async () => {
    state.rows = [
      {
        payload: { previousFileUrl: OLDER, previousFileName: "v1.pdf" },
        createdAt: new Date("2026-12-12T10:00:00Z"),
      },
    ];
    state.deleted = [{ fileUrl: OLDER }];
    await expect(
      deleteConvocationVersion(actor, assembly, name),
    ).rejects.toMatchObject({ statusCode: 404 });
    state.deleted = [];
    state.rows = [];
    await expect(
      deleteConvocationVersion(actor, assembly, name),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(recordEvent).not.toHaveBeenCalled();
    expect(removeStoredPdf).not.toHaveBeenCalled();
  });

  it("never deletes the current one", async () => {
    state.currentUrl = OLDER;
    state.rows = [
      {
        payload: { previousFileUrl: OLDER, previousFileName: "v1.pdf" },
        createdAt: new Date("2026-12-12T10:00:00Z"),
      },
    ];
    await expect(
      deleteConvocationVersion(actor, assembly, name),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(removeStoredPdf).not.toHaveBeenCalled();
  });
});

describe("findReplacedConvocation", () => {
  const name = OLD.split("/").pop()!;

  it("finds a replaced one until it is deleted", async () => {
    state.replaced = [
      { assemblyId: "a1", status: "convened", fileName: "v1.pdf" },
    ];
    expect(await findReplacedConvocation(name)).toEqual(state.replaced[0]);
    state.deleted = [{ fileUrl: OLD }];
    expect(await findReplacedConvocation(name)).toBeNull();
  });
});
