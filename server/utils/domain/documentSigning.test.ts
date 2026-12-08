import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";

// Who may sign a document and when it can be signed (documentSigning.ts),
// through the route functions: the writes themselves (agreementsSigning.ts)
// are spies, the database answers each awaited read with the next rows
// queued, and isApproved answers what each case sets.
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
vi.mock("./agreementsSigning", () => ({
  attachSigned: vi.fn(),
  prepareForSigning: vi.fn(),
  preparedSigningFile: vi.fn(async () => ({ path: "/x", filename: "x.pdf" })),
  removeSigned: vi.fn(),
}));
vi.mock("./documents", () => ({
  loadDocumentDto: vi.fn(async () => ({ id: "dto" })),
  STORED_PDF_NAME:
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.pdf$/,
}));
vi.mock("./agreementsRecord", () => ({ isApproved: vi.fn() }));

const {
  attachSignedDocument,
  prepareDocumentForSigning,
  preparedDocumentFile,
  removeSignedDocument,
  requireDocumentSigner,
} = await import("./documentSigning");
const { attachSigned, prepareForSigning, removeSigned } =
  await import("./agreementsSigning");
const { isApproved } = await import("./agreementsRecord");
const { testActor } = await import("../../testing/actor");

type Ctx = Parameters<typeof requireDocumentSigner>[0];

const assembly = { id: "s1", slug: "80-ago" };
const doc = (over: Record<string, unknown> = {}) => ({
  id: "d1",
  title: "Presupuesto 2027",
  kind: "budget",
  status: "published",
  format: "structured",
  generated: null,
  signed: true,
  voted: true,
  finalVoteId: "v1",
  consolidatedVersionId: "c1",
  baseVersionId: "b1",
  proponentMemberId: "m-t",
  coProponentMemberIds: ["m-co"],
  ...over,
});
const ctx = (
  actor: ReturnType<typeof testActor>,
  over: Record<string, unknown> = {},
): Ctx => ({ actor, assembly, document: doc(over) }) as unknown as Ctx;

const presenter = () => testActor({ memberId: "m-t" });
const coPresenter = () => testActor({ memberId: "m-co" });
const manager = () =>
  testActor({ permissions: [PERMISSION_KEYS.DOCUMENT_MANAGE] });
const stranger = () => testActor({ memberId: "m-x" });

const status = (statusCode: number) => expect.objectContaining({ statusCode });

beforeEach(() => {
  reads.queue = [];
  reads.count = 0;
  vi.mocked(attachSigned).mockReset();
  vi.mocked(prepareForSigning).mockReset();
  vi.mocked(removeSigned).mockReset();
  vi.mocked(isApproved).mockReset();
  vi.mocked(isApproved).mockResolvedValue(true);
});

describe("requireDocumentSigner", () => {
  it("lets the main presenter's accounts sign a budget, never a co-presenter's", () => {
    expect(() => requireDocumentSigner(ctx(presenter()))).not.toThrow();
    expect(() => requireDocumentSigner(ctx(coPresenter()))).toThrow(
      status(403),
    );
  });

  it("lets a manager take a budget's signed PDF away, not sign it", () => {
    expect(() => requireDocumentSigner(ctx(manager()))).toThrow(status(403));
    expect(() => requireDocumentSigner(ctx(manager()), true)).not.toThrow();
  });

  it("lets the managers sign an acta, not the Secretaría's account alone", () => {
    const acta = { kind: "minutes", proponentMemberId: "m-se" };
    expect(() => requireDocumentSigner(ctx(manager(), acta))).not.toThrow();
    expect(() =>
      requireDocumentSigner(ctx(testActor({ memberId: "m-se" }), acta)),
    ).toThrow(status(403));
  });

  it("answers 404 for what is not signed, after the permission", () => {
    expect(() =>
      requireDocumentSigner(ctx(presenter(), { signed: false })),
    ).toThrow(status(404));
    expect(() =>
      requireDocumentSigner(ctx(presenter(), { format: "file" })),
    ).toThrow(status(404));
    expect(() =>
      requireDocumentSigner(
        ctx(presenter(), { generated: "agreements_record" }),
      ),
    ).toThrow(status(404));
    // A stranger learns nothing about whether it is signed.
    expect(() =>
      requireDocumentSigner(ctx(stranger(), { signed: false })),
    ).toThrow(status(403));
  });

  it("guards the download and the removal too", async () => {
    await expect(
      preparedDocumentFile(ctx(coPresenter()), "para firmar"),
    ).rejects.toThrow(status(403));
    const lock = "2026-12-06T10:00:00.000Z";
    await expect(
      removeSignedDocument(ctx(coPresenter()), lock),
    ).rejects.toThrow(status(403));
    await removeSignedDocument(ctx(manager()), lock);
    // With the signing's lock the page read (FIR-4).
    expect(removeSigned).toHaveBeenCalledWith(
      expect.anything(),
      assembly,
      expect.objectContaining({ id: "d1" }),
      "document_signature_removed",
      lock,
    );
  });
});

describe("when a document can be signed", () => {
  it("refuses a text not in force", async () => {
    await expect(
      attachSignedDocument(
        ctx(presenter(), { status: "submitted" }),
        {} as never,
      ),
    ).rejects.toThrow(status(409));
    await expect(
      attachSignedDocument(
        ctx(presenter(), { consolidatedVersionId: null }),
        {} as never,
      ),
    ).rejects.toThrow(status(409));
    expect(attachSigned).not.toHaveBeenCalled();
  });

  it("refuses a voted text its final vote did not approve", async () => {
    vi.mocked(isApproved).mockResolvedValue(false);
    await expect(prepareDocumentForSigning(ctx(presenter()))).rejects.toThrow(
      status(409),
    );
    expect(prepareForSigning).not.toHaveBeenCalled();
  });

  it("refuses a text with passages pending conciliation", async () => {
    reads.queue = [[{ pending: [{ key: "k" }] }]];
    await expect(prepareDocumentForSigning(ctx(presenter()))).rejects.toThrow(
      status(409),
    );
  });

  it("refuses when nobody can sign it", async () => {
    // A budget whose presenter is not in the roster.
    reads.queue = [[{ pending: null }], []];
    await expect(prepareDocumentForSigning(ctx(presenter()))).rejects.toThrow(
      status(409),
    );
    // An acta with nobody holding the Secretaría Ejecutiva.
    reads.queue = [[{ pending: null }], [{ holderName: " " }]];
    await expect(
      prepareDocumentForSigning(
        ctx(manager(), { kind: "minutes", proponentMemberId: "m-se" }),
      ),
    ).rejects.toThrow(status(409));
    expect(prepareForSigning).not.toHaveBeenCalled();
  });

  it("prepares it with the visible signature of whoever signs", async () => {
    // An acta: the Secretaría Ejecutiva's.
    reads.queue = [
      [{ pending: null }],
      [{ kind: "executive", name: "SE", holderName: "Nombre", intranetId: 7 }],
    ];
    await prepareDocumentForSigning(
      ctx(manager(), { kind: "minutes", proponentMemberId: "m-se" }),
    );
    expect(vi.mocked(prepareForSigning).mock.calls[0]![2]).toMatchObject({
      signature: "secretary",
      closing: { name: "Nombre" },
      events: { prepared: "document_signing_prepared" },
    });
    // A CEA office: its holder's Intranet account.
    reads.queue = [
      [{ pending: null }],
      [
        {
          kind: "executive",
          name: "Tesorería",
          holderName: "Persona",
          intranetId: 42,
        },
      ],
    ];
    await prepareDocumentForSigning(ctx(presenter()));
    expect(vi.mocked(prepareForSigning).mock.calls[1]![2]).toMatchObject({
      signature: 42,
      closing: { name: "Persona", office: "Tesorería" },
    });
    // A council: under its own name, with no image.
    reads.queue = [
      [{ pending: null }],
      [{ kind: "asociado", name: "Consejo", holderName: null, intranetId: 9 }],
    ];
    await prepareDocumentForSigning(ctx(presenter()));
    expect(vi.mocked(prepareForSigning).mock.calls[2]![2]).toMatchObject({
      signature: null,
      closing: { name: "Consejo", office: null },
    });
  });

  it("attaches the signed PDF with no closing of its own", async () => {
    reads.queue = [
      [{ pending: null }],
      [
        {
          kind: "asociado",
          name: "Consejo",
          holderName: null,
          intranetId: null,
        },
      ],
    ];
    const file = { data: Buffer.from("%PDF-"), fields: {} } as never;
    await attachSignedDocument(
      ctx(presenter(), { voted: false, consolidatedVersionId: null }),
      file,
    );
    expect(attachSigned).toHaveBeenCalledTimes(1);
    const [, onAssembly, subject, sent] =
      vi.mocked(attachSigned).mock.calls[0]!;
    expect(onAssembly).toBe(assembly);
    expect(subject).toMatchObject({
      closing: null,
      signature: null,
      events: { signed: "document_signed" },
    });
    expect(sent).toBe(file);
    // A report nothing votes asks no approval.
    expect(isApproved).not.toHaveBeenCalled();
  });
});
