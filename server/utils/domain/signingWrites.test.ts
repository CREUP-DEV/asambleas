import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A path that takes a signature away goes through voidSigning, which leaves
 * `document_signature_voided` for whoever signs it («Avisos») and the
 * «Firmar» task: clearSigning, which tells nobody, is called only inside
 * agreementsSignedFile.ts (voidSigning, and discardSigning for a signing
 * nobody can see or a document being deleted, itself called only from
 * documents.ts). The acta de acuerdos' regeneration once called it directly
 * and its signers were never told (FIR-3).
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

  it("calls discardSigning only where «Se firma» is turned on again or a document is deleted", () => {
    // It clears a signing with no event too: only documents.ts may, in
    // updateDocument for a signing left from before 2026-12-06 that nobody
    // could see, and in removeDocument for a document that goes (FIR-6).
    expect(callersOf("discardSigning(")).toEqual(
      [...ALLOWED, "utils/domain/documents.ts"].sort(),
    );
  });

  it("removes a deleted document's signing PDFs wherever one is deleted", () => {
    // removeDocument hands them back in DeletedDocumentFiles.signing: every
    // caller removes them after its commit, as it removes the other PDFs.
    const deleting = callersOf("removeDocument(");
    expect(deleting).toEqual(
      ["utils/domain/agendaItems.ts", "utils/domain/documents.ts"].sort(),
    );
    // The agenda delete hands the files back (deleteAgendaItem) and its
    // route removes them after the commit (removeDeletedAgendaFiles).
    const agenda = readFileSync(
      join(serverDir, "utils/domain/agendaItems.ts"),
      "utf8",
    );
    const helper = agenda.slice(
      agenda.indexOf("export async function removeDeletedAgendaFiles("),
    );
    expect(helper).toMatch(/removeAllSigningFiles\(\[\w+\.signing\]\)/);
    const route = readFileSync(
      join(serverDir, "api/assemblies/[assembly]/agenda/[item].delete.ts"),
      "utf8",
    );
    expect(route.indexOf("removeDeletedAgendaFiles(")).toBeGreaterThan(
      route.indexOf("deleteAgendaItem("),
    );
    for (const path of deleting.filter(
      (path) => !path.endsWith("agendaItems.ts"),
    )) {
      const source = readFileSync(join(serverDir, path), "utf8");
      // Each call site, not the file: documents.ts removes other signings'
      // PDFs (`[voided]`) elsewhere. What follows the call up to the next
      // export (deleteDocument's body) must
      // remove the `signing` that removeDocument handed back.
      const calls = [...source.matchAll(/(?<!function )removeDocument\(/g)];
      expect(calls.length, `${path} calls removeDocument`).toBeGreaterThan(0);
      for (const call of calls) {
        const after = source.slice(call.index);
        const end = after.indexOf("\nexport ");
        expect(
          end === -1 ? after : after.slice(0, end),
          `${path} removes the deleted document's signing PDFs`,
        ).toMatch(/removeAllSigningFiles\(\[\w+\.signing\]\)/);
      }
    }
  });

  it("removes a deleted assembly's documents' signing PDFs", () => {
    // Deleting a draft assembly lets its documents cascade without
    // removeDocument: assemblyDocumentFiles reads what they leave on disk,
    // signing PDFs included, and the deletion removes it after its commit
    // (DAT-3).
    expect(callersOf("assemblyDocumentFiles(")).toEqual(
      ["utils/domain/assemblyWrites.ts", "utils/domain/documents.ts"].sort(),
    );
    const source = readFileSync(
      join(serverDir, "utils/domain/assemblyWrites.ts"),
      "utf8",
    );
    expect(source).toContain("removeAllSigningFiles(");
    expect(source).toContain("removeStoredPdf(");
  });
});
