import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PACKAGE_LAYOUT_VERSION,
  assemblyPackageDir,
  piecesDir,
  sweepAllPackageDirs,
  sweepPackageDir,
  zipFileName,
} from "./storage";

const ASSEMBLY = "s0qdyr93v4q6xc6nuh2c7zx5";
const OLD = "1".repeat(32);
const NEW = "2".repeat(32);

function state(fingerprint: string, pieces: string[], layout?: number) {
  return {
    fingerprint,
    zipFile: zipFileName(fingerprint === OLD ? "en" : "es", "pdf", fingerprint),
    root: "Documentación",
    ...(layout === undefined ? {} : { layout }),
    builtAt: "2026-12-10T00:00:00.000Z",
    bytes: 1,
    includes: { documents: [], amendmentIds: [], convocationFileUrl: null },
    pieces,
  };
}

describe("sweepPackageDir", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "packages-"));
    vi.stubEnv("EXPORT_STORAGE_DIR", dir);
    const root = assemblyPackageDir(ASSEMBLY);
    await mkdir(piecesDir(ASSEMBLY), { recursive: true });
    // A state an earlier release wrote, without layout, and the current one;
    // piece "shared" is in both.
    await writeFile(
      join(root, "en-pdf.json"),
      JSON.stringify(state(OLD, ["old", "shared"])),
    );
    await writeFile(
      join(root, "es-pdf.json"),
      JSON.stringify(state(NEW, ["new", "shared"], PACKAGE_LAYOUT_VERSION)),
    );
    for (const fingerprint of [OLD, NEW]) {
      const lang = fingerprint === OLD ? "en" : "es";
      await writeFile(join(root, zipFileName(lang, "pdf", fingerprint)), "z");
    }
    for (const key of ["old", "shared", "new", "orphan"]) {
      await writeFile(join(piecesDir(ASSEMBLY), `${key}.pdf`), "p");
    }
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it("drops a state of another layout: its ZIP and the pieces only it holds", async () => {
    await sweepPackageDir(ASSEMBLY);
    expect((await readdir(assemblyPackageDir(ASSEMBLY))).sort()).toEqual(
      [
        "en-pdf.json",
        "es-pdf.json",
        "pieces",
        zipFileName("es", "pdf", NEW),
      ].sort(),
    );
    expect((await readdir(piecesDir(ASSEMBLY))).sort()).toEqual([
      "new.pdf",
      "shared.pdf",
    ]);
  });

  it("sweeps every assembly's folder, and none when there are no packages", async () => {
    await writeFile(join(dir, "packages", "stray.txt"), "x");
    await sweepAllPackageDirs();
    expect(await readdir(piecesDir(ASSEMBLY))).not.toContain("old.pdf");
    vi.stubEnv("EXPORT_STORAGE_DIR", join(dir, "missing"));
    await expect(sweepAllPackageDirs()).resolves.toBeUndefined();
  });
});
