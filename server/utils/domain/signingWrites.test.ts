import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A path that takes a signature away goes through voidSigning, which leaves
 * `document_signature_voided` for whoever signs it («Avisos») and the
 * «Firmar» task: clearSigning, which tells nobody, is called only inside
 * agreementsSignedFile.ts (voidSigning, and discardSigning for a signing
 * nobody can see, itself called only from documents.ts). The acta de acuerdos' regeneration once called it
 * directly and its signers were never told (FIR-3).
 */
const serverDir = fileURLToPath(new URL("../..", import.meta.url));
const ALLOWED = ["utils/domain/agreementsSignedFile.ts"];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : sourceFiles(path);
    }
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });
}

describe("taking a signature away", () => {
  const files = sourceFiles(serverDir);

  it("finds the server's code", () => {
    // Several hundred on 2026-12-06: a wrong path must not pass empty.
    expect(files.length).toBeGreaterThan(200);
    expect(
      files.some((path) =>
        path.endsWith(join("domain", "agreementsSignedFile.ts")),
      ),
    ).toBe(true);
  });

  const callersOf = (call: string) =>
    files
      .filter((path) => readFileSync(path, "utf8").includes(call))
      .map((path) => relative(serverDir, path).replaceAll("\\", "/"))
      .sort();

  it("calls clearSigning only from agreementsSignedFile.ts", () => {
    expect(callersOf("clearSigning(")).toEqual(ALLOWED);
  });

  it("calls discardSigning only where «Se firma» is turned on again", () => {
    // It clears a signing with no event too: only updateDocument may, for
    // a signing left from before 2026-12-06 that nobody could see.
    expect(callersOf("discardSigning(")).toEqual(
      [...ALLOWED, "utils/domain/documents.ts"].sort(),
    );
  });
});
