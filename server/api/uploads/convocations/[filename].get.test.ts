import type { H3Event } from "h3";
import { beforeEach, describe, expect, it, vi } from "vitest";

// GET /api/uploads/convocations/[filename] with the actor, the assembly's
// row and the replaced convocatorias stubbed: the current one is served to
// whoever sees the assembly, a replaced one (UXS-15) only to those who
// manage assemblies and see it, and nobody else ever gets it looked for.

const NAME = "0f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b.pdf";

const state = vi.hoisted(() => ({
  name: undefined as string | undefined,
  current: [] as { status: string; fileName: string | null }[],
  manager: false,
  seesDrafts: false,
}));
const findReplacedConvocation = vi.hoisted(() =>
  vi.fn(
    async (
      _name: string,
    ): Promise<{
      assemblyId: string;
      status: string;
      fileName: string | null;
    } | null> => null,
  ),
);
const sendStoredPdf = vi.hoisted(() =>
  vi.fn((_event: unknown, options: { name: string }) => `sent:${options.name}`),
);

vi.mock("h3", async (importOriginal) => ({
  ...(await importOriginal<typeof import("h3")>()),
  getRouterParam: () => state.name,
}));
vi.mock("../../../utils/domain/actor", () => ({
  requireActor: async () => ({ user: { id: "someone" } }),
  canManageAssemblies: () => state.manager,
}));
vi.mock("../../../utils/domain/visibility", () => ({
  canSeeAssembly: (_actor: unknown, assembly: { status: string }) =>
    assembly.status !== "draft" || state.seesDrafts,
}));
vi.mock("../../../utils/domain/convocation", () => ({
  CONVOCATION_URL_PREFIX: "/api/uploads/convocations/",
  findReplacedConvocation,
}));
vi.mock("../../../utils/core/fileResponse", () => ({ sendStoredPdf }));
vi.mock("../../../utils/domain/documents", async () => ({
  STORED_PDF_NAME: (
    await vi.importActual<typeof import("../../../utils/core/uploadPaths")>(
      "../../../utils/core/uploadPaths",
    )
  ).STORED_PDF_NAME,
  cleanFileName: (name: string, fallback: string) => name || fallback,
}));
vi.mock("../../../db", () => {
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: async () => state.current,
  };
  return { db: { select: () => chain } };
});

const { default: handler } = await import("./[filename].get");
const event = {} as H3Event;

async function answer(): Promise<string | number | undefined> {
  try {
    return (await handler(event)) as unknown as string;
  } catch (error) {
    return (error as { statusCode?: number }).statusCode;
  }
}

beforeEach(() => {
  state.name = NAME;
  state.current = [];
  state.manager = false;
  state.seesDrafts = false;
  findReplacedConvocation.mockReset();
  findReplacedConvocation.mockResolvedValue(null);
  sendStoredPdf.mockClear();
});

describe("GET /api/uploads/convocations/[filename]", () => {
  it("serves the current one to whoever sees the assembly", async () => {
    state.current = [{ status: "convened", fileName: "convocatoria.pdf" }];
    expect(await answer()).toBe("sent:convocatoria.pdf");
    expect(findReplacedConvocation).not.toHaveBeenCalled();
  });

  it("keeps the current one of a draft assembly from who does not see it", async () => {
    state.current = [{ status: "draft", fileName: "convocatoria.pdf" }];
    expect(await answer()).toBe(404);
    state.seesDrafts = true;
    expect(await answer()).toBe("sent:convocatoria.pdf");
  });

  it("serves a replaced one to a manager, named as it was uploaded", async () => {
    state.manager = true;
    findReplacedConvocation.mockResolvedValue({
      assemblyId: "a1",
      status: "convened",
      fileName: "convocatoria-v1.pdf",
    });
    expect(await answer()).toBe("sent:convocatoria-v1.pdf");
    expect(findReplacedConvocation).toHaveBeenCalledWith(NAME);
  });

  it("never looks a replaced one up for someone who does not manage assemblies", async () => {
    findReplacedConvocation.mockResolvedValue({
      assemblyId: "a1",
      status: "convened",
      fileName: "convocatoria-v1.pdf",
    });
    expect(await answer()).toBe(404);
    expect(findReplacedConvocation).not.toHaveBeenCalled();
    expect(sendStoredPdf).not.toHaveBeenCalled();
  });

  it("keeps a replaced one of a draft assembly from a manager who does not see drafts", async () => {
    state.manager = true;
    findReplacedConvocation.mockResolvedValue({
      assemblyId: "a1",
      status: "draft",
      fileName: null,
    });
    expect(await answer()).toBe(404);
    state.seesDrafts = true;
    expect(await answer()).toBe(`sent:${NAME}`);
  });

  it("answers 404 for a file nothing names, and 400 for a name that is not a stored PDF's", async () => {
    state.manager = true;
    expect(await answer()).toBe(404);
    state.name = "../documents/x.pdf";
    expect(await answer()).toBe(400);
    expect(sendStoredPdf).not.toHaveBeenCalled();
  });
});
