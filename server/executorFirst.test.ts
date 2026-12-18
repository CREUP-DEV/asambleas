/**
 * A query helper of `server/utils/` takes the executor first and required,
 * and a handler passes `db` (ARQ-30, AGENTS.md "Database And Migrations"): a
 * default of `db` reads outside the caller's transaction without a word.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });

const root = fileURLToPath(new URL("../", import.meta.url));
const toRel = (path: string) => relative(root, path).split(sep).join("/");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("executor parameters (ARQ-30)", () => {
  it("never default to db", () => {
    const defaulted = sourceFiles(join(root, "server/utils")).flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          /\b(executor|tx)\??\s*:[^=,()]*=\s*db\b/.test(line)
            ? [`${toRel(path)}:${index + 1}`]
            : [],
        ),
    );
    expect(defaulted).toEqual([]);
  });
});
