/**
 * Guard of the writers of `live_state` (ARQ-9): only liveStateWrites.ts
 * writes the row. Each writer (the PUT and `endRecess` in assemblies.ts,
 * `writeLiveState` in documents.ts, `repointSession` in agendaWrites.ts,
 * the closing of the turns in speakers.ts) goes through `applyLiveChange`,
 * which records `live_changed` with the payload `liveChangedPayload` builds,
 * and runs itself the effects its move calls for (`applyOnScreenMarks`,
 * sessionProgress.ts). A new statement here must be added on purpose.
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
 * The statements, by file: liveStateWrites.ts holds `ensureLiveState`
 * (insert, no event) and the two of `applyLiveChange` (the PUT's upsert and
 * the update of every other writer).
 */
const WRITERS: Record<string, number> = {
  "server/utils/domain/liveStateWrites.ts": 3,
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
