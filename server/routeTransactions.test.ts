/**
 * A route authorizes, reads its params and body, calls a server function and
 * answers; the transaction, the locks and the records live in
 * `server/utils/` (ARQ-12, AGENTS.md "API Rules"), where other flows can call
 * them and Vitest can test them without mocking h3. No file of `server/api`
 * opens a transaction.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });

const root = fileURLToPath(new URL("../", import.meta.url));
const toRel = (path: string) => relative(root, path).split(sep).join("/");

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("transactions in routes (ARQ-12)", () => {
  it("never open in a route", () => {
    const withTransaction = routeFiles(join(root, "server/api"))
      .filter((path) => /\.transaction\(/.test(readFileSync(path, "utf8")))
      .map(toRel)
      .sort();
    expect(withTransaction).toEqual([]);
  });
});
