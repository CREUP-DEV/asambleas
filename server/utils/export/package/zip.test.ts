import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { unzipSync } from "fflate";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PackageEntry } from "./plan";

let dir = "";

// The files the ZIP opens, to check that stopping closes them.
const opened = vi.hoisted(() => [] as import("node:fs").ReadStream[]);
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const createReadStream = ((
    ...args: Parameters<typeof actual.createReadStream>
  ) => {
    const stream = actual.createReadStream(...args);
    opened.push(stream);
    return stream;
  }) as typeof actual.createReadStream;
  return {
    ...actual,
    default: { ...actual, createReadStream },
    createReadStream,
  };
});

// The entries' files are read from `dir`, by their key.
vi.mock("./sources", () => ({
  sourcePath: (_assemblyId: string, entry: PackageEntry) =>
    join(dir, entry.key),
}));

const { packageZipStream } = await import("./zip");

function entry(path: string, key: string): PackageEntry {
  return { path, slot: path, key, piece: { kind: "file", stored: key } };
}

/** The whole stream, read slowly when `slow`, so it pushes back. */
async function collect(stream: Readable, slow = false): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk as Buffer);
    if (slow) await new Promise((resolve) => setTimeout(resolve, 1));
  }
  return Buffer.concat(chunks);
}

const big = randomBytes(3 * 1024 * 1024 + 17);
const pdf = Buffer.from("%PDF-1.7\n%¿\nbody\n%%EOF\n", "latin1");

describe("the package's ZIP stream", () => {
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "package-zip-"));
    await writeFile(join(dir, "a"), pdf);
    await writeFile(join(dir, "b"), big);
    await writeFile(join(dir, "c"), Buffer.alloc(0));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const entries = () => [
    entry("Convocatoria.pdf", "a"),
    entry("Documentos/01. Enmiendas ª ñ €/Texto.docx", "b"),
    entry("Vacío.pdf", "c"),
  ];

  it("stores every file, in order, under its UTF-8 name", async () => {
    const buffer = await collect(packageZipStream("assembly", entries()));
    const files = unzipSync(buffer);
    expect(Object.keys(files)).toEqual(entries().map((e) => e.path));
    expect(Buffer.from(files["Convocatoria.pdf"]!).equals(pdf)).toBe(true);
    expect(
      Buffer.from(files["Documentos/01. Enmiendas ª ñ €/Texto.docx"]!).equals(
        big,
      ),
    ).toBe(true);
    expect(files["Vacío.pdf"]!.length).toBe(0);
    // Stored, not compressed: the archive is the files plus headers.
    expect(buffer.length).toBeGreaterThan(big.length + pdf.length);
    expect(buffer.length).toBeLessThan(big.length + pdf.length + 1024);
  });

  it("reads as a ZIP elsewhere too, with a slow reader", async () => {
    const buffer = await collect(packageZipStream("assembly", entries()), true);
    const zip = await JSZip.loadAsync(buffer);
    const names = Object.values(zip.files)
      .filter((file) => !file.dir)
      .map((file) => file.name);
    expect(names).toEqual(entries().map((e) => e.path));
    const read = await zip
      .file("Documentos/01. Enmiendas ª ñ €/Texto.docx")!
      .async("nodebuffer");
    expect(read.equals(big)).toBe(true);
  });

  it("writes an empty archive for no entries", async () => {
    const buffer = await collect(packageZipStream("assembly", []));
    expect(Object.keys(unzipSync(buffer))).toEqual([]);
  });

  it("fails the stream when a file is missing", async () => {
    await expect(
      collect(
        packageZipStream("assembly", [
          entry("Convocatoria.pdf", "a"),
          entry("Falta.pdf", "missing"),
        ]),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("closes the file being read when the reader stops", async () => {
    // The large file first, so it is still being read at the first chunk.
    opened.length = 0;
    const stream = packageZipStream("assembly", [
      entry("Grande.docx", "b"),
      entry("Vacío.pdf", "c"),
    ]);
    for await (const _chunk of stream) break;
    await new Promise((resolve) => setImmediate(resolve));
    expect(stream.destroyed).toBe(true);
    // Only the file being read was opened, and it is closed.
    expect(opened).toHaveLength(1);
    expect(opened[0]!.destroyed).toBe(true);
  });
});
