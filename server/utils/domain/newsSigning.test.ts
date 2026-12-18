import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";

// The signers' scope of the notices (an acta to sign again) through
// loadWorkNews itself: the database answers each awaited read with the next
// rows queued and keeps every `where` it was given, and visibility lets
// everything through, so the wiring is checked: who gets the scope, its
// query, when a notice stands and what each row carries.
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
  canSeePositions: () => true,
  isDocumentPresenter: () => false,
  redactMember: (_actor: unknown, member: unknown) => member,
  seesOthersValidatedAmendments: () => true,
  seesUnpublishedPositions: () => true,
}));

const {
  loadWorkNews,
  newsValue,
  signatureVoidStands,
  signingRowsOnce,
  isSigningNews,
  NEWS_SIGNATURE_VOIDED,
} = await import("./news");
const { findAmendmentSummariesByIds } = await import("./amendments");
const { testActor, TEST_ACTOR_ID } = await import("../../testing/actor");

const dialect = new PgDialect();
const render = (value: unknown) => dialect.sqlToQuery(value as SQL);

const NOW = new Date("2026-11-26T12:00:00Z");
const assembly = {
  ref: {
    id: "s1",
    slug: "80-ago",
    label: "80.ª AGO",
    number: 80,
    type: "AGO" as const,
  },
  settings: {} as never,
  status: "in_session" as const,
  endDate: new Date("2026-12-31T00:00:00.000Z"),
};
const acta = {
  id: "d1",
  slug: "acta-79-ago",
  title: "Acta de la 79.ª AGO",
  status: "published",
  proponentMemberId: null,
  submittedByUserId: null,
  positionsPublishedAt: null,
  positionsDebateStartedAt: null,
  acceptedAmendments: "vote",
  finalVoteId: "v1",
  consolidatedVersionId: "ver2",
  baseVersionId: "ver0",
  voted: true,
  kind: "minutes",
  generated: null,
  proponentKind: null,
};

/** A budget its treasurer signs, voted and approved. */
const budget = {
  ...acta,
  id: "d3",
  slug: "presupuesto",
  title: "Presupuesto",
  kind: "budget",
  proponentMemberId: "m-t",
  proponentKind: "executive",
};

function voided(
  id: string,
  minutesAgo: number,
  over: Record<string, unknown> = {},
) {
  return {
    id,
    assemblyId: "s1",
    entityType: "document",
    entityId: "d1",
    type: "document_signature_voided",
    payload: { reason: "form_correction", fileName: "acta.pdf" },
    actorUserId: "mesa-user",
    actorMemberId: null,
    impersonationId: null,
    createdAt: new Date(NOW.getTime() - minutesAgo * 60_000),
    ...over,
  };
}

/** An account of the Secretaría Ejecutiva, which signs the actas. */
const signer = (over: Parameters<typeof testActor>[0] = {}) =>
  testActor({
    memberId: "m-se",
    permissions: [PERMISSION_KEYS.DOCUMENT_MANAGE],
    ...over,
  });

beforeEach(() => {
  reads.queue = [];
  reads.count = 0;
  reads.wheres = [];
  vi.mocked(findAmendmentSummariesByIds).mockReset();
  vi.mocked(findAmendmentSummariesByIds).mockResolvedValue([]);
});

describe("the signers' rules", () => {
  it("keeps the signature notices of the documents signed", () => {
    expect(isSigningNews(voided("e", 1), true)).toBe(true);
    expect(isSigningNews(voided("e", 1), false)).toBe(false);
    expect(
      isSigningNews(voided("e", 1, { entityType: "amendment" }), true),
    ).toBe(false);
  });

  it("stands until a signature signs the text in force", () => {
    const document = {
      consolidatedVersionId: "ver2",
      baseVersionId: "ver0",
      voted: true,
    };
    const signedAt = new Date("2026-11-26T11:00:00Z");
    expect(signatureVoidStands(document, undefined)).toBe(true);
    // The row emptied by clearSigning.
    expect(
      signatureVoidStands(document, {
        url: null,
        signedAt: null,
        versionId: null,
      }),
    ).toBe(true);
    // Signed for an earlier text.
    expect(
      signatureVoidStands(document, {
        url: "/api/files/x.pdf",
        signedAt,
        versionId: "ver1",
      }),
    ).toBe(true);
    expect(
      signatureVoidStands(document, {
        url: "/api/files/x.pdf",
        signedAt,
        versionId: "ver2",
      }),
    ).toBe(false);
    // No approved text in force (final vote annulled or rejected): nothing
    // to sign yet, so it waits hidden.
    expect(
      signatureVoidStands(
        { consolidatedVersionId: null, baseVersionId: "ver0", voted: true },
        { url: "/api/files/x.pdf", signedAt, versionId: null },
      ),
    ).toBe(false);
    expect(
      signatureVoidStands(
        { consolidatedVersionId: null, baseVersionId: "ver0", voted: true },
        undefined,
      ),
    ).toBe(false);
    // A text nothing votes (a report): its published one is signed.
    const report = {
      consolidatedVersionId: null,
      baseVersionId: "ver0",
      voted: false,
    };
    expect(signatureVoidStands(report, undefined)).toBe(true);
    expect(
      signatureVoidStands(report, {
        url: "/api/files/x.pdf",
        signedAt,
        versionId: "ver0",
      }),
    ).toBe(false);
  });

  it("keeps the latest row per document", () => {
    const rows = [
      { id: "new", entityId: "d1", signing: true },
      { id: "other", entityId: "d2", signing: true },
      { id: "old", entityId: "d1", signing: true },
      { id: "news", entityId: "d1", signing: false },
    ];
    expect(signingRowsOnce(rows).map((row) => row.id)).toEqual([
      "new",
      "other",
      "news",
    ]);
  });

  it("tells nothing of a document whose latest change turned «Se firma» off", () => {
    // Turned on again later: the «Firmar» task asks for it, and the older
    // correction never stands in for the latest row.
    const rows = [
      {
        id: "disabled",
        entityId: "d1",
        signing: true,
        payload: { reason: "signing_disabled" },
      },
      {
        id: "correction",
        entityId: "d1",
        signing: true,
        payload: { reason: "form_correction" },
      },
      {
        id: "other",
        entityId: "d2",
        signing: true,
        payload: { reason: "signer_changed" },
      },
    ];
    expect(signingRowsOnce(rows).map((row) => row.id)).toEqual(["other"]);
    // A newer change after it tells again.
    expect(
      signingRowsOnce([
        {
          id: "kind",
          entityId: "d1",
          signing: true,
          payload: { reason: "kind_changed" },
        },
        ...rows,
      ]).map((row) => row.id),
    ).toEqual(["kind", "other"]);
  });

  it("says why as the value", () => {
    expect(
      newsValue("document_signature_voided", {
        reason: "unanimity_changed",
      }),
    ).toBe("unanimity_changed");
    // The acta de acuerdos regenerated, and a change of who signs a
    // document or of its kind (2026-12-06).
    for (const reason of [
      "record_regenerated",
      "signer_changed",
      "kind_changed",
    ]) {
      expect(newsValue("document_signature_voided", { reason })).toBe(reason);
    }
  });

  it("stands for the acta de acuerdos regenerated until it is signed again", () => {
    // voidSigning emptied the row, and the regeneration wrote a new
    // consolidated version.
    const record = {
      consolidatedVersionId: "ver3",
      baseVersionId: "ver0",
      voted: true,
    };
    expect(
      signatureVoidStands(record, {
        url: null,
        signedAt: null,
        versionId: null,
      }),
    ).toBe(true);
    expect(
      signatureVoidStands(record, {
        url: "/api/uploads/agreements/x.pdf",
        signedAt: new Date("2026-12-06T11:00:00Z"),
        versionId: "ver3",
      }),
    ).toBe(false);
  });
});

describe("loadWorkNews, the signers' scope", () => {
  it("tells the Secretaría the latest per document, while it stands, and watches what it signs", async () => {
    reads.queue = [
      // The member's scope: presented, answered, authored, over its own.
      [],
      [],
      [],
      [],
      // The documents it signs.
      [{ id: "d1" }, { id: "d2" }],
      // The signers' query, newest first.
      [
        voided("unanimity", 5, { payload: { reason: "unanimity_changed" } }),
        voided("signed-again", 8, { entityId: "d2" }),
        voided("first", 30),
      ],
      // The signings of those documents: d2 is signed for its text again.
      [
        { documentId: "d1", url: null, signedAt: null, versionId: null },
        {
          documentId: "d2",
          url: "/api/files/d2.pdf",
          signedAt: new Date(NOW.getTime() - 60_000),
          versionId: "ver7",
        },
      ],
      // The documents.
      [acta, { ...acta, id: "d2", consolidatedVersionId: "ver7" }],
    ];
    const result = await loadWorkNews(signer(), [assembly], NOW);
    expect(result.watchDocumentIds).toEqual(["d1", "d2"]);
    expect(result.watchAssemblyIds).toEqual([]);
    expect(result.news).toHaveLength(1);
    expect(result.news[0]).toMatchObject({
      id: "unanimity",
      type: "document_signature_voided",
      value: "unanimity_changed",
      document: { id: "d1", slug: "acta-79-ago" },
      amendment: null,
      ownAmendment: false,
    });
    expect(result.news[0]).not.toHaveProperty("asMesa");
    expect(result.news[0]).not.toHaveProperty("agreementsRecord");
  });

  it("reads the account's own acts, and tells them", async () => {
    reads.queue = [
      // The member's scope: presented, answered, authored, over its own.
      [],
      [],
      [],
      [],
      [{ id: "d1" }],
      [voided("mine", 2, { actorUserId: TEST_ACTOR_ID })],
      [],
      [acta],
    ];
    const result = await loadWorkNews(signer(), [assembly], NOW);
    expect(result.news.map((item) => item.id)).toEqual(["mine"]);
    // The events' query leaves the account's own acts in.
    const query = reads.wheres
      .map((where) => render(where))
      .find((rendered) => rendered.params.includes(NEWS_SIGNATURE_VOIDED));
    expect(query).toBeDefined();
    expect(query!.sql).not.toContain("actor_user_id");
  });

  it("marks the acta de acuerdos, which is signed on its own page", async () => {
    reads.queue = [
      // The member's scope: presented, answered, authored, over its own.
      [],
      [],
      [],
      [],
      [{ id: "d1" }],
      [voided("record", 2, { payload: { reason: "final_vote_annulled" } })],
      [],
      [{ ...acta, generated: "agreements_record" }],
    ];
    const result = await loadWorkNews(signer(), [assembly], NOW);
    expect(result.news[0]).toMatchObject({
      value: "final_vote_annulled",
      agreementsRecord: true,
    });
  });

  it("reads the actas for the Secretaría Ejecutiva only", async () => {
    reads.queue = [...Array.from({ length: 4 }, () => []), [{ id: "d1" }]];
    await loadWorkNews(signer(), [assembly], NOW);
    // The fifth read is the documents the member signs.
    const signed = render(reads.wheres[4]);
    expect(signed.sql).toContain("exists (select 1 from");
    expect(signed.params).toEqual(expect.arrayContaining(["m-se", "minutes"]));
  });

  it("tells the main presenter to sign its own document again", async () => {
    reads.queue = [
      // The member's scope: presented, answered, authored, over its own.
      [{ id: "d3" }],
      [],
      [],
      [],
      // Its own signed documents.
      [{ id: "d3" }],
      // The general events, then the signers' ones.
      [],
      [voided("budget", 2, { entityId: "d3" })],
      // The signings, then the documents.
      [],
      [budget],
    ];
    const result = await loadWorkNews(
      testActor({ memberId: "m-t" }),
      [assembly],
      NOW,
    );
    expect(result.news.map((item) => item.id)).toEqual(["budget"]);
    // Voted: signed from its «Consolidado».
    expect(result.news[0]).not.toHaveProperty("signedOnDocument");
    expect(result.watchDocumentIds).toEqual(["d3"]);
    // Read only for its own documents.
    const query = reads.wheres
      .map((where) => render(where))
      .find((rendered) => rendered.params.includes(NEWS_SIGNATURE_VOIDED));
    expect(query!.params).toContain("d3");
  });

  it("sends a report nothing votes to its own page", async () => {
    const report = {
      ...budget,
      id: "d4",
      slug: "memoria",
      title: "Memoria",
      kind: "report",
      voted: false,
      finalVoteId: null,
      consolidatedVersionId: null,
    };
    reads.queue = [
      [{ id: "d4" }],
      [],
      [],
      [],
      [{ id: "d4" }],
      [],
      [
        voided("report", 2, {
          entityId: "d4",
          payload: { reason: "signer_changed" },
        }),
      ],
      [],
      [report],
    ];
    const result = await loadWorkNews(
      testActor({ memberId: "m-t" }),
      [assembly],
      NOW,
    );
    expect(result.news[0]).toMatchObject({
      id: "report",
      value: "signer_changed",
      signedDocument: true,
      signedOnDocument: true,
    });
    expect(result.news[0]).not.toHaveProperty("agreementsRecord");
  });

  it("reads nothing of it for an account that only manages documents", async () => {
    // An Admin or the Presidencia may sign an acta, but it is not their task.
    const result = await loadWorkNews(
      testActor({ permissions: [PERMISSION_KEYS.DOCUMENT_MANAGE] }),
      [assembly],
      NOW,
    );
    expect(result).toEqual({
      news: [],
      watchDocumentIds: [],
      watchAssemblyIds: [],
      watchPresentedDocumentIds: [],
      watchAmendmentIds: [],
    });
    expect(reads.count).toBe(0);
  });
});
