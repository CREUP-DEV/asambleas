import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A result a toast already says is not also written to an `sr-only` live
 * region: Nuxt UI's toasts are announced, and a screen reader would read it
 * twice (AGENTS.md, FIR-9). The signing panel, the calendar, the
 * convocatoria and the document's manage menu once did.
 */
const appDir = fileURLToPath(new URL("..", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(vue|ts)$/.test(entry.name) && !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });
}

const keysOf = (source: string, pattern: RegExp): Set<string> =>
  new Set([...source.matchAll(pattern)].map((match) => match[1]!));

describe("live regions and toasts", () => {
  const files = sourceFiles(appDir);

  it("finds the app's code", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("never announce the text a toast of the same file shows", () => {
    const doubled = files.flatMap((path) => {
      const source = readFileSync(path, "utf8");
      // Whatever ref a live region renders, whatever it is called
      // (`announcement`, `statusText`, `status`...).
      const regions = new Set([
        "announcement",
        ...keysOf(source, /aria-live="[^"]*"[^>]*>\s*\{\{\s*(\w+)\s*\}\}/g),
      ]);
      const announced = new Set(
        [...regions].flatMap((name) => [
          ...keysOf(
            source,
            new RegExp(
              `\\b${name}\\.value\\s*=\\s*t\\(\\s*["'\`]([^"'\`]+)["'\`]`,
              "g",
            ),
          ),
        ]),
      );
      const toasted = keysOf(source, /title:\s*t\(\s*["'`]([^"'`]+)["'`]/g);
      return [...announced]
        .filter((key) => toasted.has(key))
        .map((key) => `${relative(appDir, path)}: ${key}`);
    });
    expect(doubled).toEqual([]);
  });

  it("reads any ref a live region renders", () => {
    // ManageActions' region is `statusText`, which the first pattern, made
    // for `announcement`, never read.
    const source = readFileSync(
      join(appDir, "components", "document", "ManageActions.vue"),
      "utf8",
    );
    expect(source).toMatch(
      /aria-live="[^"]*"[^>]*>\s*\{\{\s*statusText\s*\}\}/,
    );
  });

  it("leaves a signing step's result to its toast", () => {
    const source = readFileSync(
      join(appDir, "components", "signing", "Panel.vue"),
      "utf8",
    );
    const done = source.match(/function done\([^)]*\)[^{]*\{([\s\S]*?)\n\}/);
    expect(done).not.toBeNull();
    expect(done![1]).toContain('announcement.value = ""');
    expect(done![1]).toContain("toast.add(");
  });
});
