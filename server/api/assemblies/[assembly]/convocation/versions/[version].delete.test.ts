import type { H3Event } from "h3";
import { createError } from "h3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";

// DELETE …/convocation/versions/[version] with the route's actor and
// assembly stubbed: only those who may replace the signed convocatoria
// delete one it replaced (UXS-15), named by its stored file name.

const NAME = "0f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b.pdf";

const state = vi.hoisted(() => ({
  permissions: new Set<string>(),
  param: "" as string | undefined,
}));
const deleteConvocationVersion = vi.hoisted(() => vi.fn(async () => {}));
const loadConvocationVersions = vi.hoisted(() => vi.fn(async () => []));

vi.mock("h3", async (importOriginal) => ({
  ...(await importOriginal<typeof import("h3")>()),
  getRouterParam: () => state.param,
}));
vi.mock("../../../../../db", () => ({ db: {} }));
vi.mock("../../../../../utils/domain/assemblyRoute", () => ({
  resolveAssemblyRoute: async () => ({
    actor: { can: (key: string) => state.permissions.has(key) },
    assembly: { id: "a1" },
  }),
}));
vi.mock("../../../../../utils/domain/actor", () => ({
  requireCan: (actor: { can: (key: string) => boolean }, key: string) => {
    if (!actor.can(key)) throw createError({ statusCode: 403 });
  },
}));
vi.mock("../../../../../utils/domain/assemblies", () => ({
  throwAssemblyMutationError: (_scope: string, error: unknown) => {
    throw error;
  },
}));
vi.mock("../../../../../utils/domain/documents", async () => ({
  STORED_PDF_NAME: (
    await vi.importActual<
      typeof import("../../../../../utils/core/uploadPaths")
    >("../../../../../utils/core/uploadPaths")
  ).STORED_PDF_NAME,
}));
vi.mock("../../../../../utils/domain/convocation", () => ({
  deleteConvocationVersion,
  loadConvocationVersions,
}));

const { default: handler } = await import("./[version].delete");
const event = {} as H3Event;

beforeEach(() => {
  state.permissions = new Set();
  state.param = NAME;
  deleteConvocationVersion.mockClear();
  loadConvocationVersions.mockClear();
});

describe("DELETE /api/assemblies/[assembly]/convocation/versions/[version]", () => {
  it("deletes it for who manages assemblies and answers the rest", async () => {
    state.permissions.add(PERMISSION_KEYS.ASSEMBLY_MANAGE);
    await expect(handler(event)).resolves.toEqual([]);
    expect(deleteConvocationVersion).toHaveBeenCalledWith(
      expect.anything(),
      { id: "a1" },
      NAME,
    );
    expect(loadConvocationVersions).toHaveBeenCalledWith({}, "a1");
  });

  it("refuses anyone else before touching it", async () => {
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 403 });
    expect(deleteConvocationVersion).not.toHaveBeenCalled();
  });

  it("refuses a name that is not a stored PDF's", async () => {
    state.permissions.add(PERMISSION_KEYS.ASSEMBLY_MANAGE);
    for (const param of [undefined, "../x.pdf", "x.pdf"]) {
      state.param = param;
      await expect(handler(event)).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(deleteConvocationVersion).not.toHaveBeenCalled();
  });
});
