import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";

// The signing tasks (loadWorkSigning) through the function itself: the
// database answers each awaited read with the next rows queued, and every
// assembly is visible, so what is checked is which documents wait to be
// signed and where.
const reads = vi.hoisted(() => ({ queue: [] as unknown[][], count: 0 }));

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
          return () => chain();
        },
      },
    );
  return { db: { select: () => chain() } };
});
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));
vi.mock("../auth/rbac", () => ({
  getEffectivePermissions: vi.fn(),
  isAdmin: (name: string | null | undefined) => name === "Admin",
}));
vi.mock("./workRefs", () => ({
  assemblyRef: (assembly: { id: string }) => ({
    id: assembly.id,
    slug: "80-ago",
    label: "80.ª AGO",
    number: 80,
    type: "AGO",
  }),
}));
vi.mock("./visibility", () => ({ canSeeAssembly: () => true }));

const { loadWorkSigning } = await import("./workSigning");
const { testActor } = await import("../../testing/actor");

const assembly = { id: "s1", status: "closed" };
const doc = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  slug: id,
  title: id,
  kind: "budget",
  voted: true,
  finalVoteId: `v-${id}`,
  consolidatedVersionId: `c-${id}`,
  baseVersionId: `b-${id}`,
  assembly,
  ...over,
});
const treasurer = () => testActor({ memberId: "m-t" });

beforeEach(() => {
  reads.queue = [];
  reads.count = 0;
});

describe("loadWorkSigning", () => {
  it("reads nothing for an account that signs nothing", async () => {
    expect(await loadWorkSigning(testActor())).toEqual([]);
    // An Admin or the Presidencia may sign an acta, but it is not their task.
    expect(
      await loadWorkSigning(
        testActor({ permissions: [PERMISSION_KEYS.DOCUMENT_MANAGE] }),
      ),
    ).toEqual([]);
    expect(reads.count).toBe(0);
  });

  it("asks to sign an approved text and a published report, until signed", async () => {
    reads.queue = [
      // The signed documents of the presenter, closed assembly included.
      [
        doc("approved"),
        doc("rejected"),
        doc("pending"),
        doc("signed"),
        doc("resigned"),
        doc("report", {
          kind: "report",
          voted: false,
          finalVoteId: null,
          consolidatedVersionId: null,
        }),
        // Voted but not yet: no final vote, no task.
        doc("unvoted", { finalVoteId: null, consolidatedVersionId: null }),
      ],
      // Their signings: one signed for its text, one for an earlier text.
      [
        {
          documentId: "signed",
          signedFileUrl: "/x.pdf",
          signedAt: new Date(),
          signedVersionId: "c-signed",
        },
        {
          documentId: "resigned",
          signedFileUrl: "/y.pdf",
          signedAt: new Date(),
          signedVersionId: "c-old",
        },
      ],
      // The final votes.
      [
        { id: "v-approved", result: "approved" },
        { id: "v-rejected", result: "rejected" },
        { id: "v-pending", result: "approved" },
        { id: "v-signed", result: "approved" },
        { id: "v-resigned", result: "approved" },
      ],
      // The texts in force: one with a passage pending conciliation.
      [{ id: "c-pending", pending: [{ key: "k" }] }],
    ];
    const tasks = await loadWorkSigning(treasurer());
    expect(tasks.map((task) => [task.document.id, task.place])).toEqual([
      ["approved", "consolidated"],
      ["resigned", "consolidated"],
      ["report", "document"],
    ]);
  });

  it("leaves an acta to sign until the roster names the Secretaría", async () => {
    const acta = doc("acta", { kind: "minutes" });
    // The Secretaría Ejecutiva's account (signedByMember says so in SQL).
    const manager = testActor({
      memberId: "m-se",
      permissions: [PERMISSION_KEYS.DOCUMENT_MANAGE],
    });
    reads.queue = [[acta], [], [{ id: "v-acta", result: "approved" }], [], []];
    expect(await loadWorkSigning(manager)).toEqual([]);
    reads.queue = [
      [acta],
      [],
      [{ id: "v-acta", result: "approved" }],
      [],
      [{ holderName: "Nombre Apellido" }],
    ];
    expect(
      (await loadWorkSigning(manager)).map((task) => task.document.id),
    ).toEqual(["acta"]);
  });

  it("asks to sign the acta de acuerdos on its page once approved and frozen", async () => {
    const record = (id: string) =>
      doc(id, { kind: "minutes", generated: "agreements_record" });
    const secretary = testActor({
      memberId: "m-se",
      permissions: [PERMISSION_KEYS.DOCUMENT_MANAGE],
    });
    reads.queue = [
      [record("frozen"), record("open"), record("signed")],
      // Signed for its text in force: no task.
      [
        {
          documentId: "signed",
          signedFileUrl: "/api/uploads/agreements/x.pdf",
          signedAt: new Date(),
          signedVersionId: "c-signed",
        },
      ],
      [
        { id: "v-frozen", result: "approved" },
        { id: "v-open", result: "approved" },
        { id: "v-signed", result: "approved" },
      ],
      // Frozen once its consolidated version replaces another (its last
      // agreement written); not yet for the open one.
      [
        { id: "c-frozen", pending: null, replaces: "c-0" },
        { id: "c-open", pending: null, replaces: null },
        { id: "c-signed", pending: null, replaces: "c-1" },
      ],
      // No read of the roster's holder: the record never needs it.
    ];
    const tasks = await loadWorkSigning(secretary);
    expect(tasks.map((task) => [task.document.id, task.place])).toEqual([
      ["frozen", "agreements"],
    ]);
    expect(reads.count).toBe(4);
  });
});
