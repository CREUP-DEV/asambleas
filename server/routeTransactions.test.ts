/**
 * A route authorizes, reads its params and body, calls a server function and
 * answers; the transaction, the locks and the records live in
 * `server/utils/` (ARQ-12, AGENTS.md "API Rules"), where other flows can call
 * them and Vitest can test them without mocking h3. The routes below still
 * open their own transaction: the list only shrinks. Moving one out removes
 * it from here; a new route never joins it.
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

const STILL_IN_THE_ROUTE = [
  "server/api/admin/roles/[id]/permissions.put.ts",
  "server/api/admin/users/[id]/member.put.ts",
  "server/api/admin/users/[id]/permissions.put.ts",
  "server/api/admin/users/[id]/role.put.ts",
  "server/api/assemblies/[assembly]/agenda/[item].delete.ts",
  "server/api/assemblies/[assembly]/agenda/[item].put.ts",
  "server/api/assemblies/[assembly]/agenda/index.post.ts",
  "server/api/assemblies/[assembly]/agenda/reorder.put.ts",
  "server/api/assemblies/[assembly]/calendar.put.ts",
  "server/api/assemblies/[assembly]/index.delete.ts",
  "server/api/assemblies/[assembly]/index.put.ts",
  "server/api/assemblies/index.post.ts",
  "server/api/members/[id].put.ts",
  "server/api/members/index.post.ts",
];

describe("transactions in routes (ARQ-12)", () => {
  it("open only in the routes not moved to server/utils yet", () => {
    const withTransaction = routeFiles(join(root, "server/api"))
      .filter((path) => /\.transaction\(/.test(readFileSync(path, "utf8")))
      .map(toRel)
      .sort();
    expect(withTransaction).toEqual([...STILL_IN_THE_ROUTE].sort());
  });
});
