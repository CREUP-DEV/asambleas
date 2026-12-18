import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  READ_FETCH_OPTIONS,
  READ_RETRY_DELAY_MS,
  READ_RETRY_SPREAD_MS,
  readRetryDelay,
} from "./readRetry";

const appDir = fileURLToPath(new URL("../..", import.meta.url));

/** The app's source files, tests left out. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(vue|ts)$/.test(entry.name) && !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });
}

/** The code of a file without its comments, which name these freely. */
function code(source: string): string {
  return source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

describe("readRetryDelay", () => {
  it("waits 300 to 800 ms at random before a failed read's retry", () => {
    expect(readRetryDelay(() => 0)).toBe(300);
    expect(readRetryDelay(() => 0.999)).toBe(799);
    for (const random of [0, 0.25, 0.5, 0.9999]) {
      const delay = readRetryDelay(() => random);
      expect(delay).toBeGreaterThanOrEqual(READ_RETRY_DELAY_MS);
      expect(delay).toBeLessThan(READ_RETRY_DELAY_MS + READ_RETRY_SPREAD_MS);
    }
  });

  it("shares only the delay, so writes keep ofetch's no retry", () => {
    expect(Object.keys(READ_FETCH_OPTIONS)).toEqual(["retryDelay"]);
    const delay = READ_FETCH_OPTIONS.retryDelay();
    expect(delay).toBeGreaterThanOrEqual(READ_RETRY_DELAY_MS);
    expect(delay).toBeLessThan(READ_RETRY_DELAY_MS + READ_RETRY_SPREAD_MS);
  });
});

describe("reads", () => {
  const files = sourceFiles(appDir);

  it("finds the app's code", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("all go through the readers that share the retry delay", () => {
    // `useReadFetch.ts` builds them; `useApi.ts` reads with the same options
    // and writes with `$fetch`, which never retries a write.
    const allowed = new Set([
      join("composables", "fetch", "useReadFetch.ts"),
      join("composables", "api", "useApi.ts"),
    ]);
    const bare = files.flatMap((path) => {
      const name = relative(appDir, path);
      if (allowed.has(name)) return [];
      const body = code(readFileSync(path, "utf8"));
      return [
        ...body.matchAll(
          /\buse(?:Lazy)?Fetch\s*[<(]|\$fetch\s*(?:[<(]|\.raw\b|\.create\b)|=\s*\$fetch\b/g,
        ),
      ].map((match) => `${name}: ${match[0]}`);
    });
    expect(bare).toEqual([]);
  });

  it("uses the shared delay in api.get", () => {
    const source = readFileSync(
      join(appDir, "composables", "api", "useApi.ts"),
      "utf8",
    );
    // `get` reads with readRequestOptions, which adds the delay (and the
    // caller's abort signal, REC-9).
    const get = source.match(/function get<T>\([\s\S]*?\n {2}\}/);
    expect(get?.[0]).toContain("readRequestOptions(");
    const options = source.match(
      /function readRequestOptions\([\s\S]*?\r?\n\}\r?\n/,
    );
    expect(options?.[0]).toContain("...READ_FETCH_OPTIONS");
  });
});
