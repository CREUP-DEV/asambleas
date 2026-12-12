import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A refresh after a live event or a write never joins a read already on its
 * way (REC-8; AGENTS.md, «API Rules»): that read may have left before the
 * change, and would bring back what the change replaced. These scans keep
 * the rule from coming back by accident.
 */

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

describe("refreshes that never join an older read (REC-8)", () => {
  it("never asks a refresh to join a read on its way", () => {
    const joined = sourceFiles(appDir).flatMap((path) => {
      const body = readFileSync(path, "utf8");
      return [...body.matchAll(/\.refresh\(\s*\{\s*dedupe:\s*"defer"/g)].map(
        () => relative(appDir, path),
      );
    });
    expect(joined).toEqual([]);
  });

  it("hands useAssemblyAgenda's callers a refresh that replaces", () => {
    const source = readFileSync(
      join(appDir, "composables", "assembly", "useCurrentAssembly.ts"),
      "utf8",
    );
    const agenda = source.match(
      /export function useAssemblyAgenda\(\)[\s\S]*?\r?\n\}\r?\n/,
    );
    expect(agenda?.[0]).toBeDefined();
    // Not the shared fetch's own refresh, which defers (useAgendaFetch).
    expect(agenda?.[0]).not.toContain("refresh: result.refresh");
    expect(agenda?.[0]).toMatch(/liveRefresh\(\s*agendaFetchKey\(/);
    expect(agenda?.[0]).toContain('result.refresh({ dedupe: "cancel" })');
  });
});
