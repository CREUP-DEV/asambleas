import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Taking a signing away (voidSigning, clearSigning, discardSigning) inside a
// fake transaction: each awaited read answers the next rows queued, and
// every `set` written is kept. The files live in a temporary upload
// directory (UPLOAD_STORAGE_DIR).
vi.mock("./events", () => ({ recordEvent: vi.fn() }));

const { recordEvent } = await import("./events");
const {
  AGREEMENTS_URL_PREFIX,
  clearSigning,
  discardSigning,
  readPreparedFile,
  removeAllSigningFiles,
  voidSigning,
} = await import("./agreementsSignedFile");
const { testActor } = await import("../../testing/actor");

type Executor = Parameters<typeof clearSigning>[0];

function fakeTx(rows: unknown[][]) {
  const queue = [...rows];
  const sets: Record<string, unknown>[] = [];
  const locks: string[] = [];
  const read = (): unknown => ({
    then: (
      resolve: (value: unknown) => unknown,
      reject: (error: unknown) => unknown,
    ) => Promise.resolve(queue.shift() ?? []).then(resolve, reject),
    for: (mode: string) => {
      locks.push(mode);
      return read();
    },
  });
  const tx = {
    select: () => ({ from: () => ({ where: () => read() }) }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          sets.push(values);
        },
      }),
    }),
  };
  return { tx: tx as unknown as Executor, sets, locks };
}

const pdf = () => `${randomUUID()}.pdf`;
const target = { assemblyId: "a1", documentId: "d1" };
let dir: string;
const previousDir = process.env.UPLOAD_STORAGE_DIR;

beforeEach(async () => {
  vi.mocked(recordEvent).mockReset();
  dir = await mkdtemp(join(tmpdir(), "signing-"));
  process.env.UPLOAD_STORAGE_DIR = dir;
});

afterEach(async () => {
  if (previousDir === undefined) delete process.env.UPLOAD_STORAGE_DIR;
  else process.env.UPLOAD_STORAGE_DIR = previousDir;
  await rm(dir, { recursive: true, force: true });
});

describe("voidSigning", () => {
  it("does nothing without a signing", async () => {
    const { tx, sets } = fakeTx([[]]);
    expect(await voidSigning(tx, target, testActor(), "signer_changed")).toBe(
      null,
    );
    expect(sets).toEqual([]);
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it("does nothing for a row with nothing prepared nor signed", async () => {
    const { tx, sets } = fakeTx([[{ prepared: null, signed: null }]]);
    expect(await voidSigning(tx, target, testActor(), "kind_changed")).toBe(
      null,
    );
    expect(sets).toEqual([]);
  });

  it("clears a PDF only prepared, telling nobody", async () => {
    const prepared = pdf();
    const { tx, sets, locks } = fakeTx([
      [{ prepared, signed: null, signedName: null }],
      [{ preparedFile: prepared, signedFileUrl: null }],
    ]);
    expect(
      await voidSigning(tx, target, testActor(), "form_correction"),
    ).toEqual({ prepared, signed: null });
    // The signing row is locked before it is written.
    expect(locks).toEqual(["update"]);
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject({
      versionId: null,
      preparedFile: null,
      signedFileUrl: null,
      signedVersionId: null,
    });
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it("tells whoever signs it when a signed PDF was published", async () => {
    const prepared = pdf();
    const signed = pdf();
    const url = `${AGREEMENTS_URL_PREFIX}${signed}`;
    const { tx } = fakeTx([
      [{ prepared, signed: url, signedName: "Acta firmada.pdf" }],
      [{ preparedFile: prepared, signedFileUrl: url }],
    ]);
    const actor = testActor();
    expect(await voidSigning(tx, target, actor, "record_regenerated")).toEqual({
      prepared,
      signed,
    });
    expect(recordEvent).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordEvent).mock.calls[0]![1]).toMatchObject({
      assemblyId: "a1",
      entityType: "document",
      entityId: "d1",
      documentId: "d1",
      type: "document_signature_voided",
      payload: { reason: "record_regenerated", fileName: "Acta firmada.pdf" },
      actor,
    });
  });

  it("never names a file outside the signed PDFs' route", async () => {
    const { tx } = fakeTx([
      [{ prepared: null, signed: "/api/files/x.pdf", signedName: "x.pdf" }],
      [{ preparedFile: null, signedFileUrl: "/api/files/x.pdf" }],
    ]);
    expect(
      await voidSigning(tx, target, testActor(), "signing_disabled"),
    ).toEqual({ prepared: null, signed: null });
  });
});

describe("clearSigning and discardSigning", () => {
  it("answer no files without a row", async () => {
    const { tx, sets } = fakeTx([[]]);
    expect(await clearSigning(tx, "d1")).toEqual({
      prepared: null,
      signed: null,
    });
    expect(sets).toEqual([]);
  });

  it("discards a signing left behind, with no event", async () => {
    const prepared = pdf();
    const signed = pdf();
    const { tx, sets } = fakeTx([
      [
        {
          preparedFile: prepared,
          signedFileUrl: `${AGREEMENTS_URL_PREFIX}${signed}`,
        },
      ],
    ]);
    expect(await discardSigning(tx, "d1")).toEqual({ prepared, signed });
    expect(sets).toHaveLength(1);
    expect(recordEvent).not.toHaveBeenCalled();
  });
});

describe("the signing's files", () => {
  it("removes the files a void left, skipping the nulls", async () => {
    const a = pdf();
    const b = pdf();
    const kept = pdf();
    for (const name of [a, b, kept]) await writeFile(join(dir, name), "x");
    await removeAllSigningFiles([
      null,
      { prepared: a, signed: null },
      { prepared: null, signed: b },
      // Missing already, or not a stored name: nothing fails.
      { prepared: pdf(), signed: "../x.pdf" },
    ]);
    expect(await readdir(dir)).toEqual([kept]);
  });

  it("reads a stored PDF prepared, or null when it is gone", async () => {
    const name = pdf();
    await writeFile(join(dir, name), "%PDF-1.7 prepared");
    expect((await readPreparedFile(name))?.toString()).toBe(
      "%PDF-1.7 prepared",
    );
    expect(await readPreparedFile(pdf())).toBe(null);
    expect(await readPreparedFile("../secret.pdf")).toBe(null);
    expect(await readPreparedFile(null)).toBe(null);
  });
});
