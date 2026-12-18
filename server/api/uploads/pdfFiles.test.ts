import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Every route that serves a stored PDF answers a `Range` (pdf.js reads a
 * long PDF in parts) through sendFileRange, never the whole file with
 * sendReadStream; the signed PDFs once did (FIR-8). They all answer through
 * sendStoredPdf (server/utils/core/fileResponse.ts, ARQ-43), which does it
 * once. Its rate limiter bucket is checked in server/securityRules.test.ts
 * (PDF_FILE_RULES).
 */
const uploadsDir = fileURLToPath(new URL(".", import.meta.url));
const fileResponse = fileURLToPath(
  new URL("../../utils/core/fileResponse.ts", import.meta.url),
);

const handlers = readdirSync(uploadsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap((entry) =>
    readdirSync(join(uploadsDir, entry.name))
      .filter((name) => name.endsWith(".get.ts"))
      .map((name) => join(entry.name, name)),
  )
  .map((path) => path.replaceAll("\\", "/"))
  .sort();

const pdfHandlers = handlers.filter((path) => {
  const source = readFileSync(join(uploadsDir, path), "utf8");
  return (
    source.includes("sendStoredPdf(") ||
    source.includes('"Content-Type": "application/pdf"')
  );
});

describe("the routes that serve a stored PDF", () => {
  it("are found", () => {
    expect(pdfHandlers).toEqual([
      "agreements/[filename].get.ts",
      "convocations/[filename].get.ts",
      "documents/[filename].get.ts",
    ]);
  });

  it.each(pdfHandlers)("answer through sendStoredPdf: %s", (path) => {
    const source = readFileSync(join(uploadsDir, path), "utf8");
    expect(source).toContain("sendStoredPdf(");
    expect(source).not.toContain("sendReadStream");
  });

  it("answer a Range", () => {
    const source = readFileSync(fileResponse, "utf8");
    expect(source).toContain("sendFileRange(");
    expect(source).toContain('"Accept-Ranges": "bytes"');
    expect(source).toContain('"Content-Type": "application/pdf"');
    expect(source).not.toContain("sendReadStream");
  });

  // Named inline as every download names its file (ARQ-43): the same ASCII
  // fallback («80.a») and the real name as filename*.
  it("name the PDF as every download does", () => {
    const source = readFileSync(fileResponse, "utf8");
    expect(source).toContain(
      '"Content-Disposition": inlineDisposition(options.name)',
    );
    expect(source).toContain('return contentDisposition("inline", name');
    expect(source).toContain(
      'return contentDisposition("attachment", filename',
    );
  });
});
