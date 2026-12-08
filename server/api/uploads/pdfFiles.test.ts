import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Every route that serves a stored PDF answers a `Range` (pdf.js reads a
 * long PDF in parts) through sendFileRange, never the whole file with
 * sendReadStream; the signed PDFs once did (FIR-8). Its rate limiter bucket
 * is checked in server/securityRules.test.ts (PDF_FILE_RULES).
 */
const uploadsDir = fileURLToPath(new URL(".", import.meta.url));

const pdfHandlers = readdirSync(uploadsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap((entry) =>
    readdirSync(join(uploadsDir, entry.name))
      .filter((name) => name.endsWith(".get.ts"))
      .map((name) => join(entry.name, name)),
  )
  .filter((path) =>
    readFileSync(join(uploadsDir, path), "utf8").includes(
      '"Content-Type": "application/pdf"',
    ),
  )
  .map((path) => path.replaceAll("\\", "/"))
  .sort();

describe("the routes that serve a stored PDF", () => {
  it("are found", () => {
    expect(pdfHandlers).toEqual([
      "agreements/[filename].get.ts",
      "convocations/[filename].get.ts",
      "documents/[filename].get.ts",
    ]);
  });

  it.each(pdfHandlers)("answer a Range: %s", (path) => {
    const source = readFileSync(join(uploadsDir, path), "utf8");
    expect(source).toContain("sendFileRange(");
    expect(source).toContain('"Accept-Ranges": "bytes"');
    expect(source).not.toContain("sendReadStream");
  });
});
