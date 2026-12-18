import type { H3Event } from "h3";
import { createError } from "h3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";

// GET …/convocation/versions with the route's actor and assembly stubbed:
// only those who may replace the signed convocatoria list the ones it
// replaced (UXS-15).

const state = vi.hoisted(() => ({ permissions: new Set<string>() }));
const loadConvocationVersions = vi.hoisted(() =>
  vi.fn(async (_executor: unknown, _id: string) => [
    {
      url: "/api/uploads/convocations/0f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b.pdf",
      name: "v1.pdf",
      uploadedAt: "2026-11-01T09:00:00.000Z",
      replacedAt: "2026-12-14T10:00:00.000Z",
    },
  ]),
);

vi.mock("../../../../utils/domain/assemblyRoute", () => ({
  resolveAssemblyRoute: async () => ({
    actor: { can: (key: string) => state.permissions.has(key) },
    assembly: { id: "a1" },
  }),
}));
vi.mock("../../../../utils/domain/actor", () => ({
  requireCan: (actor: { can: (key: string) => boolean }, key: string) => {
    if (!actor.can(key)) throw createError({ statusCode: 403 });
  },
}));
vi.mock("../../../../db", () => ({ db: {} }));
vi.mock("../../../../utils/domain/convocation", () => ({
  loadConvocationVersions,
}));

const { default: handler } = await import("./versions.get");
const event = {} as H3Event;

beforeEach(() => {
  state.permissions = new Set();
  loadConvocationVersions.mockClear();
});

describe("GET /api/assemblies/[assembly]/convocation/versions", () => {
  it("lists the replaced convocatorias to who manages assemblies", async () => {
    state.permissions.add(PERMISSION_KEYS.ASSEMBLY_MANAGE);
    const versions = await handler(event);
    expect(versions.map((version) => version.name)).toEqual(["v1.pdf"]);
    expect(loadConvocationVersions).toHaveBeenCalledWith({}, "a1");
  });

  it("refuses anyone else before reading them", async () => {
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 403 });
    expect(loadConvocationVersions).not.toHaveBeenCalled();
  });
});
