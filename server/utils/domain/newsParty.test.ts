import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The parties' scope of the notices («Te toca responder», UXM-8) through
// loadWorkNews itself: the database answers each awaited read with the next
// rows queued and keeps every `where` it was given, the home task's rule
// (findTransactionalsAwaitingMember) is stubbed, and visibility lets
// everything through, so the wiring is checked: when the scope is read,
// which event carries the row, when it stands and what it carries.
const reads = vi.hoisted(() => ({
  queue: [] as unknown[][],
  count: 0,
  wheres: [] as unknown[],
}));

vi.mock("../../db", () => {
  const chain = (): unknown =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === "then") {
            return (resolve: (value: unknown) => unknown) => {
              reads.count += 1;
              return resolve(reads.queue.shift() ?? []);
            };
          }
          if (prop === "where") {
            return (condition: unknown) => {
              reads.wheres.push(condition);
              return chain();
            };
          }
          return () => chain();
        },
      },
    );
  return { db: { select: () => chain(), selectDistinct: () => chain() } };
});
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));
vi.mock("../auth/rbac", () => ({
  getEffectivePermissions: vi.fn(),
  isAdmin: (name: string | null | undefined) => name === "Admin",
}));
vi.mock("./amendments", () => ({
  canSeeLoadedAmendment: () => true,
  findAmendmentSummariesByIds: vi.fn(),
  findTransactionalsAwaitingMember: vi.fn(),
}));
vi.mock("./presenters", () => ({
  coPresentedBy: () => undefined,
  withCoPresenterIds: async (_executor: unknown, rows: object[]) =>
    rows.map((row) => ({ ...row, coProponentMemberIds: [] })),
}));
vi.mock("./impersonators", () => ({
  impersonatedByFor: () => null,
  loadImpersonators: async () => new Map(),
  seesImpersonator: () => false,
}));
vi.mock("./visibility", () => ({
  canSeeDocument: () => true,
  canSeeExecutiveMembers: () => true,
  canSeePositions: () => true,
  isDocumentPresenter: () => false,
  redactMember: (_actor: unknown, member: unknown) => member,
  seesOthersValidatedAmendments: () => true,
  seesUnpublishedPositions: () => true,
}));

const {
  loadWorkNews,
  isPartyAnswerNews,
  partyAnswerRowIds,
  partyAnswerStands,
} = await import("./news");
const { findAmendmentSummariesByIds, findTransactionalsAwaitingMember } =
  await import("./amendments");
const { testActor } = await import("../../testing/actor");
const { dedupeNews } = await import("~~/shared/utils/notices");

const dialect = new PgDialect();
const render = (value: unknown) => dialect.sqlToQuery(value as SQL);

const NOW = new Date("2026-12-16T12:00:00Z");
const assembly = {
  ref: {
    id: "s1",
    slug: "81-ago",
    label: "81.ª AGO",
    number: 81,
    type: "AGO" as const,
  },
  settings: {} as never,
  status: "convened" as const,
  endDate: new Date("2026-12-31T00:00:00.000Z"),
};
const document = {
  id: "d1",
  slug: "ponencia",
  title: "Ponencia",
  status: "published",
  publishedAt: new Date("2026-12-01T10:00:00Z"),
  proponentMemberId: "m-pres",
  submittedByUserId: null,
  positionsPublishedAt: null,
  positionsDebateStartedAt: null,
  acceptedAmendments: "vote",
  finalVoteId: null,
  consolidatedVersionId: null,
  baseVersionId: "ver0",
  voted: true,
  kind: "report",
  generated: null,
  proponentKind: "university",
};
/** T2, over the member's amendment A1, waiting for its answer. */
const t2 = {
  id: "t2",
  documentId: "d1",
  code: "T2",
  kind: "transactional",
  status: "submitted",
  admission: "pending",
  validatedAt: null,
  publishedAt: null,
};

function event(
  id: string,
  type: string,
  minutesAgo: number,
  over: Record<string, unknown> = {},
) {
  return {
    id,
    assemblyId: "s1",
    entityType: "amendment",
    entityId: "t2",
    type,
    payload: {},
    actorUserId: "u-proposer",
    actorMemberId: "m-proposer",
    impersonationId: null,
    createdAt: new Date(NOW.getTime() - minutesAgo * 60_000),
    ...over,
  };
}

const submitted = (id: string, minutesAgo: number) =>
  event(id, "amendment_submitted", minutesAgo, {
    payload: { code: "T2", awaitsAuthors: true, admission: "pending" },
  });
/** Back by itself: A2, whose settling had closed it, was reopened. */
const restored = (id: string, minutesAgo: number) =>
  event(id, "amendment_reopened", minutesAgo, {
    payload: { reason: "source_reopened", sourceCode: "A2" },
    actorUserId: "u-mesa",
    actorMemberId: null,
  });

/** The member's scope reads: presented, answered, authored, over its own. */
const memberScope = [
  [],
  [],
  [
    {
      id: "a1",
      documentId: "d1",
      status: "submitted",
      positionsPublishedAt: null,
      positionsDebateStartedAt: null,
    },
  ],
  [{ id: "t2", sourceId: "a1", documentId: "d1" }],
  // The documents it signs.
  [],
];

const party = () => testActor({ memberId: "m-me" });

beforeEach(() => {
  reads.queue = [];
  reads.count = 0;
  reads.wheres = [];
  vi.mocked(findAmendmentSummariesByIds).mockReset();
  vi.mocked(findAmendmentSummariesByIds).mockResolvedValue([t2] as never);
  vi.mocked(findTransactionalsAwaitingMember).mockReset();
  vi.mocked(findTransactionalsAwaitingMember).mockResolvedValue([
    { id: "t2" },
  ] as never);
});

describe("the parties' rules", () => {
  it("keeps the events that asked a party still to answer", () => {
    expect(isPartyAnswerNews(submitted("e", 1), true)).toBe(true);
    expect(isPartyAnswerNews(restored("e", 1), true)).toBe(true);
    expect(isPartyAnswerNews(submitted("e", 1), false)).toBe(false);
    // Presented with every party accepted: nobody to ask.
    expect(isPartyAnswerNews(event("e", "amendment_submitted", 1), true)).toBe(
      false,
    );
    expect(
      isPartyAnswerNews(
        event("e", "acceptance_recorded", 1, {
          payload: { decision: "accepted", memberId: "m-other" },
        }),
        true,
      ),
    ).toBe(false);
    expect(
      isPartyAnswerNews({ ...submitted("e", 1), entityType: "document" }, true),
    ).toBe(false);
  });

  it("takes the latest request per transactional, once", () => {
    const rows = [
      restored("back", 2),
      event("accepted", "acceptance_recorded", 3, {
        payload: { decision: "accepted", memberId: "m-other" },
      }),
      restored("back-before", 5),
      submitted("asked", 9),
      { ...submitted("other", 4), entityId: "t3" },
      { ...submitted("answered", 6), entityId: "t4" },
    ];
    expect([...partyAnswerRowIds(rows, new Set(["t2", "t3"]))]).toEqual([
      "back",
      "other",
    ]);
  });

  it("stands while the answer is due in a document published and not voted", () => {
    const open = {
      status: "published",
      finalVoteId: null,
      consolidatedVersionId: null,
    };
    expect(partyAnswerStands(true, open)).toBe(true);
    expect(partyAnswerStands(false, open)).toBe(false);
    expect(partyAnswerStands(true, { ...open, finalVoteId: "v1" })).toBe(false);
    expect(
      partyAnswerStands(true, { ...open, consolidatedVersionId: "ver1" }),
    ).toBe(false);
    expect(partyAnswerStands(true, { ...open, status: "withdrawn" })).toBe(
      false,
    );
  });

  it("is never dropped as a reopening said by an answer", () => {
    const at = new Date(NOW).toISOString();
    const base = {
      assembly: assembly.ref,
      document: { id: "d1", slug: "ponencia", title: "Ponencia" },
      amendment: { id: "t2", code: "T2", kind: "transactional" as const },
      ownAmendment: false,
      by: null,
      value: null,
      at,
    };
    const list = [
      { ...base, id: "answer", type: "position_changed", value: "reject" },
      { ...base, id: "turn", type: "amendment_reopened", asParty: true },
      { ...base, id: "reopened", type: "amendment_reopened" },
    ];
    expect(dedupeNews(list).map((item) => item.id)).toEqual(["answer", "turn"]);
  });
});

describe("loadWorkNews, the parties' scope", () => {
  it("tells «Te toca responder» once, on the latest request, while it is due", async () => {
    reads.queue = [
      ...memberScope,
      // The general query: the restore, told to the authors over their own.
      [restored("back", 5)],
      // The parties' query, newest first.
      [restored("back", 5), submitted("asked", 60)],
      // The documents.
      [document],
    ];
    const result = await loadWorkNews(party(), [assembly], NOW);
    expect(findTransactionalsAwaitingMember).toHaveBeenCalledWith(
      ["d1"],
      "m-me",
    );
    expect(result.news).toHaveLength(1);
    expect(result.news[0]).toMatchObject({
      id: "back",
      type: "amendment_reopened",
      asParty: true,
      amendment: { id: "t2", code: "T2", kind: "transactional" },
      document: { id: "d1", slug: "ponencia" },
    });
    expect(result.watchAmendmentIds).toContain("t2");
    // The parties' query reads the account's own acts too, as a task.
    const query = reads.wheres
      .map((where) => render(where))
      .find((rendered) => rendered.sql.includes("awaitsAuthors"));
    expect(query).toBeDefined();
    expect(query!.sql).not.toContain("actor_user_id");
  });

  it("goes once answered, and the restore tells it again as before", async () => {
    vi.mocked(findTransactionalsAwaitingMember).mockResolvedValue([]);
    reads.queue = [
      ...memberScope,
      [restored("back", 5)],
      // No parties' query: nothing waits for the member.
      [document],
    ];
    const result = await loadWorkNews(party(), [assembly], NOW);
    expect(result.news).toHaveLength(1);
    expect(result.news[0]).toMatchObject({
      id: "back",
      type: "amendment_reopened",
      value: "A2",
    });
    expect(result.news[0]).not.toHaveProperty("asParty");
  });

  it("leaves it out once the document is voted", async () => {
    reads.queue = [
      ...memberScope,
      [],
      [submitted("asked", 60)],
      [{ ...document, finalVoteId: "v1" }],
    ];
    const result = await loadWorkNews(party(), [assembly], NOW);
    expect(result.news).toEqual([]);
  });

  it("reads nothing more for a member with no transactional over its amendments", async () => {
    reads.queue = [[], [], [], [], []];
    const result = await loadWorkNews(party(), [assembly], NOW);
    expect(findTransactionalsAwaitingMember).not.toHaveBeenCalled();
    expect(result.news).toEqual([]);
    expect(reads.count).toBe(5);
  });
});
