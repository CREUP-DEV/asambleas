import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("h3", () => ({
  createError: (input: {
    statusCode: number;
    message: string;
    data?: unknown;
  }) => Object.assign(new Error(input.message), input),
}));
vi.mock("../../db", () => ({ db: {} }));
// visibility.ts takes the predicates from ./actorRules, which actor.ts
// re-exports: one set of mocks serves both.
const actorRules = vi.hoisted(() => ({
  canManageDocuments: vi.fn(() => false),
}));
vi.mock("./actorRules", () => actorRules);
vi.mock("./actor", () => ({
  ...actorRules,
  UNLINKED_ACCOUNT_MESSAGE: "unlinked",
}));
vi.mock("./agendaWrites", () => ({
  bindAutoItem: vi.fn(),
  insertAutoItem: vi.fn(),
  lockAssembly: vi.fn(),
}));
vi.mock("./documents", () => ({
  FILE_FORMAT_REFUSED_MESSAGE: "format",
  hashBlocks: vi.fn(),
  loadMilestones: vi.fn(async () => ({})),
  requireMember: vi.fn(),
  requireMembers: vi.fn(),
  requireNotOthersAutoItem: vi.fn(),
  requirePresentersMayPresent: vi.fn(),
  requireSubmissionTarget: vi.fn(),
  uniqueDocumentSlug: vi.fn(),
}));
vi.mock("./events", () => ({ recordEvent: vi.fn() }));
vi.mock("./executiveMembers", () => ({ resolveBodyMembers: vi.fn() }));
vi.mock("./presenters", () => ({
  planPresenters: vi.fn(),
  PRESENTERS_MESSAGES: {},
  saveCoProponents: vi.fn(),
}));

const documentHelpers = await import("./documents");
const { resolveBodyMembers } = await import("./executiveMembers");
const { planPresenters } = await import("./presenters");
const { canManageDocuments } = await import("./actor");
const { db } = await import("../../db");
const { documents } = await import("../../db/schema");
const { createDocuments } = await import("./documentCreate");
const { ASSEMBLY_CLOSED_REASON, DOCUMENTS_DEADLINE_PASSED_REASON } =
  await import("~~/shared/constants/errorReasons");

type Ctx = Parameters<typeof createDocuments>[0];

/** A member that may present documents, linked to its member. */
const member = {
  memberId: "member-1",
  can: () => true,
} as unknown as Ctx["actor"];

type Input = Parameters<typeof createDocuments>[1][number];

function create(
  status: Ctx["assembly"]["status"],
  kinds: Input["kind"][] = ["resolution"],
) {
  return createDocuments(
    { actor: member, assembly: { id: "a1", status }, agendaItemId: "i1" },
    kinds.map((kind) => ({ title: "Documento", kind }) as Input),
  );
}

/**
 * documents_close passed two days ago; reports_close (in a day) and
 * candidacies_close (in two) still ahead.
 */
function betweenDeadlines() {
  const now = Date.now();
  vi.mocked(documentHelpers.loadMilestones).mockResolvedValue({
    documents_close: new Date(now - 2 * 86_400_000),
    reports_close: new Date(now + 86_400_000),
    candidacies_close: new Date(now + 2 * 86_400_000),
  });
}

/** Stops right after the deadline checks: nothing is planned or written. */
const PLANNED = new Error("planned");

describe("createDocuments by a member", () => {
  beforeEach(() => {
    vi.mocked(documentHelpers.loadMilestones).mockResolvedValue({});
    vi.mocked(resolveBodyMembers).mockRejectedValue(PLANNED);
  });

  it("names a closed assembly, not a stale read", async () => {
    await expect(create("closed")).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: ASSEMBLY_CLOSED_REASON },
    });
  });

  it("names a past documents_close, not a stale read", async () => {
    betweenDeadlines();
    await expect(create("convened")).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: DOCUMENTS_DEADLINE_PASSED_REASON },
    });
  });

  it("takes a candidacy or a venue until candidacies_close", async () => {
    betweenDeadlines();
    await expect(create("convened", ["candidacy"])).rejects.toBe(PLANNED);
    await expect(create("convened", ["venue"])).rejects.toBe(PLANNED);
  });

  it("takes a report past documents_close", async () => {
    betweenDeadlines();
    await expect(create("convened", ["report"])).rejects.toBe(PLANNED);
  });

  it("takes a report past reports_close too: it only reads late", async () => {
    vi.mocked(documentHelpers.loadMilestones).mockResolvedValue({
      documents_close: new Date(Date.now() - 2 * 86_400_000),
      reports_close: new Date(Date.now() - 86_400_000),
    });
    await expect(create("convened", ["report"])).rejects.toBe(PLANNED);
  });

  it("refuses a candidacy past candidacies_close", async () => {
    vi.mocked(documentHelpers.loadMilestones).mockResolvedValue({
      candidacies_close: new Date(Date.now() - 86_400_000),
    });
    await expect(create("convened", ["candidacy"])).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: DOCUMENTS_DEADLINE_PASSED_REASON },
    });
  });

  it("names the row of several that is past its deadline", async () => {
    betweenDeadlines();
    await expect(
      create("convened", ["candidacy", "resolution"]),
    ).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: DOCUMENTS_DEADLINE_PASSED_REASON, index: 1 },
    });
  });
});

describe("createDocuments: «Se firma»", () => {
  /** The values of the documents row each create inserts. */
  let inserted: Record<string, unknown>[];

  beforeEach(() => {
    inserted = [];
    vi.mocked(documentHelpers.loadMilestones).mockResolvedValue({});
    vi.mocked(resolveBodyMembers).mockResolvedValue({
      named: "member-1",
      listed: [],
    } as never);
    vi.mocked(planPresenters).mockReturnValue({
      proponentMemberId: "member-1",
      coProponentMemberIds: [],
    });
    const tx = {
      select: () => ({
        from: () => ({
          where: async () => [{ id: "i1", acceptsSubmissions: false }],
        }),
      }),
      insert: (table: unknown) => ({
        values: (values: Record<string, unknown>) => {
          if (table === documents) inserted.push(values);
          return { returning: async () => [{ id: "d1" }] };
        },
      }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    };
    (db as { transaction?: unknown }).transaction = (
      run: (executor: typeof tx) => unknown,
    ) => run(tx);
  });

  function createAs(manager: boolean, input: Partial<Input>) {
    vi.mocked(canManageDocuments).mockReturnValue(manager);
    return createDocuments(
      {
        actor: { ...member, user: { id: "u1" } } as Ctx["actor"],
        assembly: { id: "a1", status: "convened" },
        agendaItemId: "i1",
      },
      [{ title: "Documento", format: "structured", ...input } as Input],
    );
  }

  it("takes the kind's default", async () => {
    await createAs(false, { kind: "minutes" });
    await createAs(false, { kind: "budget" });
    await createAs(false, { kind: "report" });
    await createAs(false, { kind: "resolution" });
    expect(inserted.map((row) => row.signed)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it("ignores a presenter's value", async () => {
    await createAs(false, { kind: "resolution", signed: true });
    await createAs(false, { kind: "minutes", signed: false });
    expect(inserted.map((row) => row.signed)).toEqual([false, true]);
  });

  it("keeps a manager's value", async () => {
    await createAs(true, { kind: "resolution", signed: true });
    await createAs(true, { kind: "minutes", signed: false });
    expect(inserted.map((row) => row.signed)).toEqual([true, false]);
  });

  it("never signs a PDF", async () => {
    await createAs(true, { kind: "report", format: "file", signed: true });
    expect(inserted[0]?.signed).toBe(false);
  });
});
