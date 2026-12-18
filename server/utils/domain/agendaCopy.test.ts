import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../db";
import {
  AGENDA_COPY_SOURCE_EMPTY_REASON,
  AGENDA_FINAL_CONFLICT_REASON,
  AGENDA_NOT_EMPTY_REASON,
  ASSEMBLY_CLOSED_REASON,
} from "~~/shared/constants/errorReasons";
import { agendaCopyBodySchema } from "~~/shared/utils/schemas/assembly";
import type { Actor } from "./actor";
import { lockAssembly } from "./agendaWrites";
import {
  confirmFinalRootChange,
  loadAgendaDto,
  loadAgendaItems,
} from "./assemblies";
import { httpError } from "../core/http";
import { recordEvent } from "./events";
import { resolveAssembly } from "./resolvers";
import {
  copyAgenda,
  copyableAgendaItem,
  planAgendaCopy,
  type AgendaCopySource,
} from "./agendaCopy";

vi.mock("../../db", () => ({ db: { transaction: vi.fn() } }));
vi.mock("./events", () => ({ recordEvent: vi.fn() }));
vi.mock("./agendaWrites", () => ({ lockAssembly: vi.fn() }));
vi.mock("./resolvers", () => ({ resolveAssembly: vi.fn() }));
vi.mock("./assemblies", () => ({
  confirmFinalRootChange: vi.fn(),
  loadAgendaDto: vi.fn(async () => ({ items: [], documents: [] })),
  loadAgendaItems: vi.fn(),
}));

function source(
  id: string,
  parentId: string | null,
  order: number,
  extra: Partial<AgendaCopySource> = {},
): AgendaCopySource {
  return {
    id,
    parentId,
    order,
    title: `Punto ${id}`,
    description: null,
    acceptsSubmissions: false,
    submissionKinds: [],
    voted: false,
    generatedForDocumentId: null,
    hiddenWithDocumentId: null,
    titleWithheld: false,
    ...extra,
  };
}

describe("copyableAgendaItem", () => {
  it("copies an item written by hand", () => {
    expect(copyableAgendaItem(source("a", null, 0))).toBe(true);
  });

  it("never copies one that carries a document's title", () => {
    expect(
      copyableAgendaItem(source("a", "p", 0, { generatedForDocumentId: "d" })),
    ).toBe(false);
    expect(
      copyableAgendaItem(source("a", "p", 0, { hiddenWithDocumentId: "d" })),
    ).toBe(false);
    expect(
      copyableAgendaItem(source("a", "p", 0, { titleWithheld: true })),
    ).toBe(false);
  });
});

describe("planAgendaCopy", () => {
  it("lists parents before their sub-items, siblings in their order", () => {
    const plan = planAgendaCopy([
      source("b", null, 1),
      source("b2", "b", 5),
      source("a", null, 0),
      source("b1", "b", 2),
    ]);
    expect(
      plan.map((entry) => [entry.sourceId, entry.parentSourceId, entry.order]),
    ).toEqual([
      ["a", null, 0],
      ["b", null, 1],
      ["b1", "b", 0],
      ["b2", "b", 1],
    ]);
  });

  it("leaves out automatic sub-items and what hangs under them, without gaps", () => {
    const plan = planAgendaCopy([
      source("c", null, 0, { acceptsSubmissions: true }),
      source("auto", "c", 0, { generatedForDocumentId: "d1" }),
      source("under-auto", "auto", 0),
      source("kept", "c", 1, { hiddenWithDocumentId: "d2" }),
      source("own", "c", 2),
    ]);
    expect(
      plan.map((entry) => [entry.sourceId, entry.parentSourceId, entry.order]),
    ).toEqual([
      ["c", null, 0],
      ["own", "c", 0],
    ]);
  });

  it("keeps the title, description, submissions and «Se vota el punto»", () => {
    const [container, voted] = planAgendaCopy([
      source("c", null, 0, {
        title: "Resoluciones",
        description: "Una por cada área",
        acceptsSubmissions: true,
        submissionKinds: ["resolution", "resolution"],
        voted: true,
      }),
      source("v", null, 1, { voted: true }),
    ]);
    expect(container).toMatchObject({
      title: "Resoluciones",
      description: "Una por cada área",
      acceptsSubmissions: true,
      submissionKinds: ["resolution"],
      // Never stored on a container (normalizeItemVoted).
      voted: false,
    });
    expect(voted).toMatchObject({ acceptsSubmissions: false, voted: true });
  });

  it("is empty for an agenda of automatic sub-items only", () => {
    expect(
      planAgendaCopy([source("a", null, 0, { generatedForDocumentId: "d" })]),
    ).toEqual([]);
  });
});

describe("agendaCopyBodySchema", () => {
  it("takes an assembly id and an optional confirmation", () => {
    expect(
      agendaCopyBodySchema.safeParse({ sourceAssemblyId: "x" }).success,
    ).toBe(false);
    expect(
      agendaCopyBodySchema.safeParse({
        sourceAssemblyId: "ckv9x1q2a0000abcdefghijk",
        confirmFinal: true,
      }).success,
    ).toBe(true);
  });
});

describe("copyAgenda", () => {
  const actor = { user: { id: "u1" }, memberId: null } as unknown as Actor;
  const target = { id: "target", status: "convened" } as never;
  const inserted: Record<string, unknown>[] = [];
  let existing = 0;

  const tx = {
    select: () => ({
      from: () => ({ where: async () => [{ total: existing }] }),
    }),
    insert: () => ({
      values: (rows: Record<string, unknown>[]) => {
        inserted.push(...rows);
        return { returning: async () => rows.map((row) => ({ id: row.id })) };
      },
    }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    inserted.length = 0;
    existing = 0;
    vi.mocked(db.transaction).mockImplementation((async (
      run: (executor: never) => unknown,
    ) => run(tx as never)) as never);
    vi.mocked(lockAssembly).mockResolvedValue({
      id: "target",
      status: "convened",
    } as never);
    vi.mocked(resolveAssembly).mockResolvedValue({ id: "source" } as never);
    vi.mocked(confirmFinalRootChange).mockResolvedValue(false);
    vi.mocked(loadAgendaItems).mockResolvedValue([
      source("r", null, 0),
      source("s", "r", 0),
    ] as never);
  });

  it("creates the items with new ids under their new parents, one event each", async () => {
    await copyAgenda(actor, target, { sourceAssemblyId: "source" });
    expect(inserted).toHaveLength(2);
    const [root, child] = inserted;
    expect(root).toMatchObject({
      assemblyId: "target",
      parentId: null,
      order: 0,
      title: "Punto r",
    });
    expect(root?.id).not.toBe("r");
    expect(child).toMatchObject({ parentId: root?.id, title: "Punto s" });
    expect(recordEvent).toHaveBeenCalledTimes(2);
    expect(vi.mocked(recordEvent).mock.calls[0]?.[1]).toMatchObject({
      type: "agenda_item_created",
      entityId: root?.id,
      payload: { parentId: null, title: "Punto r", copiedFrom: "source" },
    });
    expect(loadAgendaDto).toHaveBeenCalledWith(actor, target);
  });

  it("marks only the root items afterFinal on a final agenda", async () => {
    vi.mocked(confirmFinalRootChange).mockResolvedValue(true);
    await copyAgenda(actor, target, {
      sourceAssemblyId: "source",
      confirmFinal: true,
    });
    const payloads = vi
      .mocked(recordEvent)
      .mock.calls.map((call) => call[1].payload);
    expect(payloads[0]).toMatchObject({ afterFinal: true });
    expect(payloads[1]).not.toHaveProperty("afterFinal");
  });

  it("asks for the confirmation on a final agenda", async () => {
    // confirmFinalRootChange's refusal (tested in agendaFinal.test.ts).
    vi.mocked(confirmFinalRootChange).mockRejectedValue(
      httpError(409, "final", { reason: AGENDA_FINAL_CONFLICT_REASON }),
    );
    await expect(
      copyAgenda(actor, target, { sourceAssemblyId: "source" }),
    ).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: AGENDA_FINAL_CONFLICT_REASON },
    });
    expect(inserted).toHaveLength(0);
  });

  it("refuses an agenda that already has items", async () => {
    existing = 3;
    await expect(
      copyAgenda(actor, target, { sourceAssemblyId: "source" }),
    ).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: AGENDA_NOT_EMPTY_REASON },
    });
    expect(inserted).toHaveLength(0);
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it("refuses a closed assembly", async () => {
    vi.mocked(lockAssembly).mockResolvedValue({
      id: "target",
      status: "closed",
    } as never);
    await expect(
      copyAgenda(actor, target, { sourceAssemblyId: "source" }),
    ).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: ASSEMBLY_CLOSED_REASON },
    });
  });

  it("refuses a source with nothing to copy, before any write", async () => {
    vi.mocked(loadAgendaItems).mockResolvedValue([
      source("a", null, 0, { generatedForDocumentId: "d" }),
    ] as never);
    await expect(
      copyAgenda(actor, target, { sourceAssemblyId: "source" }),
    ).rejects.toMatchObject({
      statusCode: 422,
      data: { reason: AGENDA_COPY_SOURCE_EMPTY_REASON },
    });
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("refuses the assembly itself as the source", async () => {
    await expect(
      copyAgenda(actor, target, { sourceAssemblyId: "target" }),
    ).rejects.toMatchObject({ statusCode: 422 });
    expect(resolveAssembly).not.toHaveBeenCalled();
  });
});
