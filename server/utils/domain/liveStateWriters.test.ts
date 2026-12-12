/**
 * Guard of the writers of `live_state` (ARQ-9): the row has a fixed list of
 * writers, each with its own `live_changed` payload and its own effects on
 * what goes on screen (`applyOnScreenMarks`, sessionProgress.ts). A new one
 * must be added here on purpose, after checking it records `live_changed`
 * and runs the effects its move calls for, or better, by going through an
 * existing writer.
 *
 * The scan sees `.update(liveState)` and `.insert(liveState)` in server code
 * and raw SQL on `live_state`. It cannot see the foreign keys of the table
 * (`onDelete: "set null"` on the agenda item and the document,
 * server/db/schema/assembly.ts), which clear the pointer without a writer:
 * that is why `clearLiveDocument` and `repointSession` move it first, before
 * a delete.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });

const root = fileURLToPath(new URL("../../../", import.meta.url));
const toRel = (path: string) => relative(root, path).split(sep).join("/");

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name.startsWith(".")) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|mts|js|mjs)$/.test(name) && !/\.test\.ts$/.test(name)
      ? [path]
      : [];
  });
}

const WRITE_LIVE_STATE = /\.(?:update|insert)\(\s*(?:[\w$]+\.)?liveState\s*\)/g;
const RAW_WRITE_LIVE_STATE =
  /\b(?:update|insert\s+into)\s+(?:"?public"?\.)?"?live_state\b/gi;

/**
 * Each writer, by file, and how many statements it holds:
 * - assemblies.ts: `endRecess` (update), `ensureLiveState` (insert, no
 *   event) and the PUT `updateLiveState` (insert or update);
 * - documents.ts: `writeLiveState` (votes on screen, `clearLiveDocument`);
 * - agendaWrites.ts: `repointSession` (an item deleted or folded under its
 *   parent);
 * - speakers.ts: hiding the turns when the session closes.
 */
const WRITERS: Record<string, number> = {
  "server/utils/domain/assemblies.ts": 3,
  "server/utils/domain/documents.ts": 1,
  "server/utils/domain/agendaWrites.ts": 1,
  "server/utils/domain/speakers.ts": 1,
};

describe("live_state writers (ARQ-9)", () => {
  it("are only the known ones", () => {
    const files = ["server", "drizzle", "scripts", "shared", "ops"].flatMap(
      (dir) => sourceFiles(join(root, dir)),
    );
    const found: Record<string, number> = {};
    for (const path of files) {
      const source = readFileSync(path, "utf8");
      const count =
        (source.match(WRITE_LIVE_STATE)?.length ?? 0) +
        (source.match(RAW_WRITE_LIVE_STATE)?.length ?? 0);
      if (count > 0) found[toRel(path)] = count;
    }
    expect(found).toEqual(WRITERS);
  });
});
