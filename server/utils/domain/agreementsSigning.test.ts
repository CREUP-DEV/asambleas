import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The signing's writes (agreementsSigning.ts) with the database faked: the
// transaction runs its callback on a fake executor whose awaited reads
// answer the next rows queued (`txReads`; `dbReads` outside it), every
// update and insert is kept, and the order of the commit and of each file
// removal is logged. The files live in a temporary upload directory, so the
// PDF prepared is read from disk as in production.
const state = vi.hoisted(() => ({
  dbReads: [] as unknown[][],
  txReads: [] as unknown[][],
  current: null as Record<string, unknown> | null,
  writes: [] as { op: string; values: Record<string, unknown> }[],
  log: [] as string[],
}));

vi.mock("../../db", () => {
  const read = (queue: () => unknown[][]): unknown => {
    const chain: Record<string, unknown> = {
      then: (resolve: (value: unknown) => unknown) =>
        resolve(queue().shift() ?? []),
    };
    for (const key of ["from", "where", "for", "limit"]) {
      chain[key] = () => chain;
    }
    return chain;
  };
  const tx = {
    select: () => read(() => state.txReads),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          state.writes.push({ op: "update", values });
        },
      }),
    }),
    insert: () => ({
      values: async (values: Record<string, unknown>) => {
        state.writes.push({ op: "insert", values });
      },
    }),
  };
  return {
    db: {
      select: () => read(() => state.dbReads),
      transaction: async (fn: (executor: unknown) => Promise<unknown>) => {
        const result = await fn(tx);
        state.log.push("commit");
        return result;
      },
    },
  };
});
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));
vi.mock("../auth/rbac", () => ({
  getEffectivePermissions: vi.fn(),
  isAdmin: (name: string | null | undefined) => name === "Admin",
}));
vi.mock("./documents", () => ({
  lockDocument: vi.fn(async () => state.current),
  storePdf: vi.fn(),
  STORED_PDF_NAME:
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.pdf$/,
}));
vi.mock("./agreementsSignedFile", async () => {
  const actual = await vi.importActual<typeof import("./agreementsSignedFile")>(
    "./agreementsSignedFile",
  );
  return {
    ...actual,
    removeStoredSigningFile: vi.fn(async (name: string | null) => {
      state.log.push(`remove:${name}`);
      await actual.removeStoredSigningFile(name);
    }),
  };
});
vi.mock("./events", () => ({ recordEvent: vi.fn() }));
vi.mock("./agreementsRecord", () => ({
  findAgreementsRecord: vi.fn(),
  isApproved: vi.fn(),
  isFrozen: vi.fn(),
  loadAgreementsRecordDto: vi.fn(),
  requireRecordManager: vi.fn(),
}));
vi.mock("../export/buildData", () => ({
  buildDocumentExportData: vi.fn(async () => ({})),
}));
vi.mock("../export/pdfRender", () => ({
  renderPdf: vi.fn(async () => ({ pdf: Buffer.from("%PDF-1.7 new") })),
}));
vi.mock("../export/assets", () => ({
  loadBrand: vi.fn(async () => ({})),
  loadPdfFonts: vi.fn(async () => ({})),
}));
vi.mock("../export/pdfBuilder", () => ({
  buildDocumentPdf: vi.fn(() => ({})),
}));
vi.mock("../members/intranet", () => ({
  INTRANET_TIMEOUT_MS: 1000,
  getIntranetApiBaseUrl: () => null,
  intranetAuthHeaders: () => ({}),
  intranetUrl: () => "",
}));
vi.mock("../core/sharp", () => ({ loadSharp: vi.fn() }));
vi.mock("../seating/intranet", () => ({
  isTooLarge: () => false,
  readCapped: vi.fn(),
}));
vi.mock("../seating/images", () => ({ sniffImageFormat: () => null }));

const { attachSigned, prepareForSigning, preparedSigningFile, removeSigned } =
  await import("./agreementsSigning");
const { storePdf } = await import("./documents");
const { recordEvent } = await import("./events");
const { AGREEMENTS_URL_PREFIX } = await import("./agreementsSignedFile");
const { testActor } = await import("../../testing/actor");

type Subject = Parameters<typeof attachSigned>[2];
type Assembly = Parameters<typeof attachSigned>[1];
type Upload = Parameters<typeof attachSigned>[3];

const assembly = { id: "s1" } as unknown as Assembly;
const document = {
  id: "d1",
  title: "Presupuesto 2027",
  kind: "budget",
  proponentMemberId: "m-t",
  signed: true,
  generated: null,
  format: "structured",
  voted: true,
  finalVoteId: "v1",
  consolidatedVersionId: "c1",
  baseVersionId: "b1",
};
const subject = {
  document,
  closing: null,
  signature: null,
  events: {
    prepared: "document_signing_prepared",
    signed: "document_signed",
    removed: "document_signature_removed",
  },
} as unknown as Subject;

const prepared = Buffer.from(
  "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n",
);
const revision = Buffer.from(
  "2 0 obj\n<< /Type /Sig /ByteRange [0 10 20 30] >>\nendobj\n%%EOF\n",
);
const signedBytes = Buffer.concat([prepared, revision]);
const upload = (data: Buffer, updatedAt = ""): Upload =>
  ({ data, fileName: "firmado.pdf", fields: { updatedAt } }) as never;

const status = (statusCode: number, reason?: string) =>
  expect.objectContaining({
    statusCode,
    ...(reason ? { data: expect.objectContaining({ reason }) } : {}),
  });

const ROW_UPDATED_AT = new Date("2026-12-06T10:00:00Z");
let dir: string;
let preparedName: string;
let storedName: string;
const previousDir = process.env.UPLOAD_STORAGE_DIR;

function signingRow(over: Record<string, unknown> = {}) {
  return {
    documentId: "d1",
    versionId: "c1",
    preparedFile: preparedName,
    preparedAt: new Date("2026-12-06T09:42:00Z"),
    signedFileUrl: null,
    signedFileName: null,
    signedVersionId: null,
    updatedAt: ROW_UPDATED_AT,
    ...over,
  };
}

const removals = () =>
  state.log.filter(
    (entry) => entry.startsWith("remove:") && entry !== "remove:null",
  );

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "signing-"));
  process.env.UPLOAD_STORAGE_DIR = dir;
  preparedName = `${randomUUID()}.pdf`;
  storedName = `${randomUUID()}.pdf`;
  await writeFile(join(dir, preparedName), prepared);
  state.dbReads = [];
  state.txReads = [];
  state.current = { ...document };
  state.writes = [];
  state.log = [];
  vi.mocked(recordEvent).mockReset();
  vi.mocked(storePdf).mockReset();
  vi.mocked(storePdf).mockImplementation(async () => {
    await writeFile(join(dir, storedName), "uploaded");
    return { fileUrl: `/api/files/${storedName}`, fileName: "firmado.pdf" };
  });
});

afterEach(async () => {
  if (previousDir === undefined) delete process.env.UPLOAD_STORAGE_DIR;
  else process.env.UPLOAD_STORAGE_DIR = previousDir;
  await rm(dir, { recursive: true, force: true });
});

describe("attachSigned", () => {
  it("refuses a PDF with no signature before storing it", async () => {
    await expect(
      attachSigned(testActor(), assembly, subject, upload(prepared)),
    ).rejects.toThrow(status(422, "signing_unsigned"));
    expect(storePdf).not.toHaveBeenCalled();
  });

  it("refuses with nothing prepared, and removes the upload", async () => {
    state.txReads = [[signingRow({ preparedFile: null })]];
    await expect(
      attachSigned(testActor(), assembly, subject, upload(signedBytes)),
    ).rejects.toThrow(status(409));
    expect(removals()).toEqual([`remove:${storedName}`]);
    expect(await readdir(dir)).toEqual([preparedName]);
  });

  it("refuses when the version prepared is no longer in force", async () => {
    state.current = { ...document, consolidatedVersionId: "c2" };
    state.txReads = [[signingRow()]];
    await expect(
      attachSigned(testActor(), assembly, subject, upload(signedBytes)),
    ).rejects.toThrow(status(409, "stale_write"));
    expect(removals()).toEqual([`remove:${storedName}`]);
  });

  it("refuses a stale lock", async () => {
    state.txReads = [[signingRow()]];
    await expect(
      attachSigned(
        testActor(),
        assembly,
        subject,
        upload(signedBytes, "2026-12-06T09:00:00Z"),
      ),
    ).rejects.toThrow(status(409, "stale_write"));
    expect(removals()).toEqual([`remove:${storedName}`]);
  });

  it("refuses a PDF that is not the one prepared", async () => {
    state.txReads = [[signingRow()]];
    const other = Buffer.concat([Buffer.from("%PDF-1.4\n%%EOF\n"), revision]);
    await expect(
      attachSigned(testActor(), assembly, subject, upload(other)),
    ).rejects.toThrow(status(422, "signing_prepared_mismatch"));
    expect(removals()).toEqual([`remove:${storedName}`]);
    expect(recordEvent).not.toHaveBeenCalled();
    expect(state.writes).toEqual([]);
  });

  it("refuses when the PDF prepared is gone from the disk", async () => {
    state.txReads = [[signingRow({ preparedFile: `${randomUUID()}.pdf` })]];
    await expect(
      attachSigned(testActor(), assembly, subject, upload(signedBytes)),
    ).rejects.toThrow(status(409, "stale_write"));
    expect(removals()).toEqual([`remove:${storedName}`]);
  });

  it("wants the signature after the prepared bytes", async () => {
    // A prepared PDF that happens to hold the words, with a plain revision.
    const tricky = Buffer.from("%PDF-1.7\n(/ByteRange [) Tj\n%%EOF\n");
    await writeFile(join(dir, preparedName), tricky);
    state.txReads = [[signingRow()]];
    await expect(
      attachSigned(
        testActor(),
        assembly,
        subject,
        upload(Buffer.concat([tricky, Buffer.from("3 0 obj\n<<>>\n%%EOF\n")])),
      ),
    ).rejects.toThrow(status(422, "signing_unsigned"));
  });

  it("publishes it, with its SHA-256, and removes the one before after the commit", async () => {
    const before = `${randomUUID()}.pdf`;
    await writeFile(join(dir, before), "old signed");
    state.txReads = [
      [signingRow({ signedFileUrl: `${AGREEMENTS_URL_PREFIX}${before}` })],
    ];
    const actor = testActor();
    await attachSigned(
      actor,
      assembly,
      subject,
      upload(signedBytes, ROW_UPDATED_AT.toISOString()),
    );
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0]!.values).toMatchObject({
      signedFileUrl: `${AGREEMENTS_URL_PREFIX}${storedName}`,
      signedFileName: "firmado.pdf",
      signedVersionId: "c1",
    });
    expect(recordEvent).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordEvent).mock.calls[0]![1]).toMatchObject({
      type: "document_signed",
      documentId: "d1",
      payload: {
        fileName: "firmado.pdf",
        replaced: true,
        sha256: createHash("sha256").update(signedBytes).digest("hex"),
      },
      actor,
    });
    expect(state.log).toEqual(["commit", `remove:${before}`]);
    expect((await readdir(dir)).sort()).toEqual(
      [preparedName, storedName].sort(),
    );
  });

  it("keeps the signed PDF before when the transaction fails", async () => {
    const before = `${randomUUID()}.pdf`;
    state.txReads = [
      [signingRow({ signedFileUrl: `${AGREEMENTS_URL_PREFIX}${before}` })],
    ];
    vi.mocked(recordEvent).mockRejectedValueOnce(new Error("boom"));
    await expect(
      attachSigned(testActor(), assembly, subject, upload(signedBytes)),
    ).rejects.toThrow("boom");
    expect(removals()).toEqual([`remove:${storedName}`]);
  });
});

describe("prepareForSigning", () => {
  const voteAt = new Date("2026-12-06T08:00:00Z");

  it("throws away the PDF rendered when the text changed meanwhile", async () => {
    state.dbReads = [[{ updatedAt: voteAt }]];
    state.current = { ...document, consolidatedVersionId: "c2" };
    await expect(
      prepareForSigning(testActor(), assembly, subject),
    ).rejects.toThrow(status(409, "stale_write"));
    // Only the PDF prepared before stays.
    expect(await readdir(dir)).toEqual([preparedName]);
    expect(removals()).toHaveLength(1);
    expect(state.writes).toEqual([]);
  });

  it("throws away the PDF rendered when who signs it changed meanwhile", async () => {
    // updateDocument voided the signing while this rendered: the PDF
    // carries the signer, the kind or «Se firma» read before.
    for (const change of [
      { proponentMemberId: "m-other" },
      { kind: "report" },
      { signed: false },
    ]) {
      state.dbReads = [[{ updatedAt: voteAt }]];
      state.txReads = [[{ updatedAt: voteAt }], [signingRow()]];
      state.current = { ...document, ...change };
      state.log = [];
      await expect(
        prepareForSigning(testActor(), assembly, subject),
      ).rejects.toThrow(status(409, "stale_write"));
      expect(await readdir(dir)).toEqual([preparedName]);
      expect(removals()).toHaveLength(1);
      expect(state.writes).toEqual([]);
      expect(recordEvent).not.toHaveBeenCalled();
    }
  });

  it("refuses when the final vote was written meanwhile", async () => {
    state.dbReads = [[{ updatedAt: voteAt }]];
    state.txReads = [[{ updatedAt: new Date("2026-12-06T08:30:00Z") }]];
    await expect(
      prepareForSigning(testActor(), assembly, subject),
    ).rejects.toThrow(status(409, "stale_write"));
    expect(await readdir(dir)).toEqual([preparedName]);
  });

  it("replaces the PDF prepared before once it commits", async () => {
    state.dbReads = [[{ updatedAt: voteAt }]];
    state.txReads = [[{ updatedAt: voteAt }], [signingRow()]];
    await prepareForSigning(testActor(), assembly, subject);
    expect(state.writes).toHaveLength(1);
    const values = state.writes[0]!.values;
    expect(state.writes[0]!.op).toBe("update");
    expect(values).toMatchObject({ versionId: "c1", preparedWithImage: false });
    expect(values.preparedFile).not.toBe(preparedName);
    expect(state.log).toEqual(["commit", `remove:${preparedName}`]);
    expect(await readdir(dir)).toEqual([values.preparedFile]);
    expect(vi.mocked(recordEvent).mock.calls[0]![1]).toMatchObject({
      type: "document_signing_prepared",
      payload: { withImage: false },
    });
  });

  it("creates the signing the first time", async () => {
    state.dbReads = [[{ updatedAt: voteAt }]];
    state.txReads = [[{ updatedAt: voteAt }], []];
    await prepareForSigning(testActor(), assembly, subject);
    expect(state.writes.map((write) => write.op)).toEqual(["insert"]);
    expect(removals()).toEqual([]);
  });
});

describe("preparedSigningFile", () => {
  it("names the download with the moment it was prepared", async () => {
    state.dbReads = [[signingRow()]];
    const file = await preparedSigningFile(document as never, "para firmar");
    expect(file.filename).toBe(
      "Presupuesto 2027 (para firmar, 2026-12-06 10.42).pdf",
    );
    expect(file.path).toBe(join(dir, preparedName));
  });

  it("answers 404 for a PDF prepared for another text", async () => {
    state.dbReads = [[signingRow({ versionId: "c0" })]];
    await expect(
      preparedSigningFile(document as never, "para firmar"),
    ).rejects.toThrow(status(404));
  });
});

describe("removeSigned", () => {
  const lock = ROW_UPDATED_AT.toISOString();

  it("does nothing without a signed PDF", async () => {
    state.txReads = [[signingRow()]];
    await removeSigned(
      testActor(),
      assembly,
      document as never,
      "document_signature_removed",
      lock,
    );
    expect(recordEvent).not.toHaveBeenCalled();
    expect(state.writes).toEqual([]);
    expect(removals()).toEqual([]);
  });

  it("clears it and removes its file after the commit", async () => {
    const signed = `${randomUUID()}.pdf`;
    await writeFile(join(dir, signed), "signed");
    state.txReads = [
      [
        signingRow({
          signedFileUrl: `${AGREEMENTS_URL_PREFIX}${signed}`,
          signedFileName: "firmado.pdf",
        }),
      ],
    ];
    await removeSigned(
      testActor(),
      assembly,
      document as never,
      "document_signature_removed",
      lock,
    );
    expect(state.writes[0]!.values).toMatchObject({
      signedFileUrl: null,
      signedVersionId: null,
    });
    expect(vi.mocked(recordEvent).mock.calls[0]![1]).toMatchObject({
      type: "document_signature_removed",
      payload: { fileName: "firmado.pdf" },
    });
    expect(state.log).toEqual(["commit", `remove:${signed}`]);
    expect(await readdir(dir)).toEqual([preparedName]);
  });

  // FIR-4: a manager with the page read before a new signature was
  // uploaded must not take that new one away, nor its file.
  it.each([
    ["read before it was signed again", "2026-12-06T09:00:00.000Z"],
    ["without the lock", ""],
  ])("refuses a removal %s, and keeps the file", async (_label, sent) => {
    const signed = `${randomUUID()}.pdf`;
    await writeFile(join(dir, signed), "signed");
    state.txReads = [
      [
        signingRow({
          signedFileUrl: `${AGREEMENTS_URL_PREFIX}${signed}`,
          signedFileName: "firmado.pdf",
        }),
      ],
    ];
    await expect(
      removeSigned(
        testActor(),
        assembly,
        document as never,
        "document_signature_removed",
        sent,
      ),
    ).rejects.toThrow(status(409, "stale_write"));
    expect(state.writes).toEqual([]);
    expect(recordEvent).not.toHaveBeenCalled();
    expect(removals()).toEqual([]);
    expect((await readdir(dir)).sort()).toEqual([preparedName, signed].sort());
  });

  // A page of the previous release sends no lock: for one release it still
  // removes, as that release did, instead of failing until a reload.
  it("removes without a lock from a page of the previous release", async () => {
    const signed = `${randomUUID()}.pdf`;
    await writeFile(join(dir, signed), "signed");
    state.txReads = [
      [
        signingRow({
          updatedAt: new Date("2026-12-07T09:00:00.000Z"),
          signedFileUrl: `${AGREEMENTS_URL_PREFIX}${signed}`,
          signedFileName: "firmado.pdf",
        }),
      ],
    ];
    await removeSigned(
      testActor(),
      assembly,
      document as never,
      "document_signature_removed",
      undefined,
    );
    expect(state.writes[0]!.values).toMatchObject({ signedFileUrl: null });
    expect(state.log).toEqual(["commit", `remove:${signed}`]);
  });

  it("does nothing without a lock when nothing is signed", async () => {
    state.txReads = [[]];
    await removeSigned(
      testActor(),
      assembly,
      document as never,
      "document_signature_removed",
      undefined,
    );
    expect(state.writes).toEqual([]);
    expect(recordEvent).not.toHaveBeenCalled();
  });
});
