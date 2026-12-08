import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * A sharp that does not load (ARR-2): the failure is logged and rejects,
 * the next call tries again, and an image is never blamed for it.
 */
vi.mock("./logger", () => ({
  logError: vi.fn(),
  logWarn: vi.fn(),
  logInfo: vi.fn(),
}));

afterEach(() => {
  vi.doUnmock("sharp");
  vi.doUnmock("../../db");
  vi.doUnmock("../domain/documents");
  vi.doUnmock("../domain/events");
  vi.resetModules();
});

describe("loadSharp when sharp does not load", () => {
  it("logs it, rejects, and tries again on the next call", async () => {
    vi.resetModules();
    let attempts = 0;
    vi.doMock("sharp", () => {
      attempts += 1;
      throw new Error("Could not load the sharp module");
    });
    const { loadSharp } = await import("./sharp");
    const { logError } = await import("./logger");
    await expect(loadSharp()).rejects.toThrow();
    // The error itself, so its message (the diagnosis) reaches the log.
    // Vitest wraps an error thrown by a mock factory in one of its own and
    // keeps the original as its cause, so the diagnosis is either one.
    expect(logError).toHaveBeenCalledWith("sharp.load", expect.any(Error));
    const logged = vi.mocked(logError).mock.calls[0]?.[1] as Error & {
      cause?: unknown;
    };
    const messages = [
      logged.message,
      (logged.cause as Error | undefined)?.message,
    ];
    expect(
      messages.some((message) =>
        message?.includes("Could not load the sharp module"),
      ),
    ).toBe(true);
    await expect(loadSharp()).rejects.toThrow();
    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  it("is a server error for a document image, not the file's 415", async () => {
    vi.resetModules();
    vi.doMock("sharp", () => {
      throw new Error("Could not load the sharp module");
    });
    // processImage reads none of these: stubbing them keeps the fresh
    // import from evaluating the whole domain graph (some 20 s on a busy
    // machine, past the test's limit).
    vi.doMock("../../db", () => ({ db: {} }));
    vi.doMock("../domain/documents", () => ({
      isTextFrozen: vi.fn(),
      requireDocumentEditor: vi.fn(),
    }));
    vi.doMock("../domain/events", () => ({ recordEvent: vi.fn() }));
    const { processImage } = await import("../domain/documentImages");
    // A valid PNG signature: the file is fine, sharp is not.
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
    ]);
    const failure = await processImage(png).then(
      () => null,
      (error: unknown) => error as { statusCode?: number },
    );
    expect(failure).not.toBeNull();
    expect(failure?.statusCode).not.toBe(415);
  });
});

/**
 * The block openers that enclose a line, read from the indentation (the
 * files are formatted): every less indented line above it, nearest first.
 */
function enclosingOpeners(lines: string[], index: number): string[] {
  const indentOf = (line: string) => line.length - line.trimStart().length;
  let indent = indentOf(lines[index]!);
  const openers: string[] = [];
  for (let i = index - 1; i >= 0 && indent > 0; i -= 1) {
    const line = lines[i]!;
    if (line.trim() === "") continue;
    if (indentOf(line) < indent) {
      openers.push(line.trim());
      indent = indentOf(line);
    }
  }
  return openers;
}

describe("callers of loadSharp", () => {
  it("load it outside any try, so a load failure is never an image's", async () => {
    const { readdir, readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const root = join(__dirname, "..", "..");
    const files = (await readdir(root, { recursive: true }))
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .map((file) => join(root, file));
    const calls: string[] = [];
    for (const file of files) {
      const lines = (await readFile(file, "utf8")).split("\n");
      lines.forEach((line, index) => {
        if (!line.includes("await loadSharp()")) return;
        calls.push(file);
        const insideTry = enclosingOpeners(lines, index).some((opener) =>
          /^(\} )?try \{$/.test(opener),
        );
        expect(insideTry, `${file}:${index + 1}`).toBe(false);
      });
    }
    // Document images, seating images and avatars, a signed PDF's signature.
    expect(calls.length).toBeGreaterThanOrEqual(3);
  });
});
