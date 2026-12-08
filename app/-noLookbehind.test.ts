import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * No regex the client loads has a lookbehind. Safari before 16.4 (iOS 16.3
 * and older) cannot parse one: a regex literal with it is a SyntaxError for
 * the whole module, and `new RegExp` with it throws where it runs. Check the
 * character before a match in code instead (`matchesNotAfter`,
 * `shared/utils/content/notAfter.ts`). Tests run in Node and may use one.
 * Any `(?<=` or `(?<!` counts, in comments too: say "lookbehind" there.
 */
const root = fileURLToPath(new URL("..", import.meta.url));
const LOOKBEHIND = /\(\?<[=!]/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(vue|ts|mts|js|mjs|html)$/.test(entry.name) &&
      !/\.test\.ts$/.test(entry.name)
      ? [path]
      : [];
  });
}

describe("regexes the client loads", () => {
  const files = [
    ...sourceFiles(join(root, "app")),
    ...sourceFiles(join(root, "shared")),
    join(root, "i18n.config.ts"),
  ];

  it("finds the app's and the shared code", () => {
    expect(files.length).toBeGreaterThan(300);
  });

  it("never use a lookbehind", () => {
    const found = files.flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          LOOKBEHIND.test(line)
            ? [`${relative(root, path).replaceAll("\\", "/")}:${index + 1}`]
            : [],
        ),
    );
    expect(found).toEqual([]);
  });
});
