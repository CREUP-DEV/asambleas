import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { escapeHtml } from "./escapeHtml";
import { isSafeHref } from "./safeHref";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** The relative modules a file imports at load (no `import type`). */
function imports(file: string): string[] {
  const source = readFileSync(file, "utf8");
  return [
    ...source.matchAll(/^import\s+(?!type\b)[^;]*?from\s+"(\.[^"]+)"/gms),
  ].flatMap((match) => {
    const target = resolve(dirname(file), `${match[1]}.ts`);
    return existsSync(target) ? [target] : [];
  });
}

/** Every relative module `entry` reaches, each with how it got there. */
function reached(entry: string): Map<string, string> {
  const start = join(root, entry);
  const seen = new Map([[start, entry]]);
  const pending = [start];
  while (pending.length > 0) {
    const file = pending.pop()!;
    for (const target of imports(file)) {
      if (seen.has(target)) continue;
      const step = relative(root, target).replaceAll("\\", "/");
      seen.set(target, `${seen.get(file)} -> ${step}`);
      pending.push(target);
    }
  }
  return seen;
}

describe("isSafeHref", () => {
  it("keeps http, https and mailto only", () => {
    expect(isSafeHref("https://example.org")).toBe(true);
    expect(isSafeHref(" HTTP://x")).toBe(true);
    expect(isSafeHref("mailto:a@b.es")).toBe(true);
    expect(isSafeHref("javascript:alert(1)")).toBe(false);
    expect(isSafeHref("/relative")).toBe(false);
    expect(isSafeHref(undefined)).toBe(false);
  });

  // The schemas and the editor's conversion load on most pages: through
  // render.ts they brought the formulas and Temml (some 68 KB gz) to pages
  // that draw no content.
  it.each([
    "shared/utils/schemas/content.ts",
    "shared/utils/content/editor.ts",
  ])("%s does not load the renderer", (entry) => {
    const graph = reached(entry);
    expect(graph.size).toBeGreaterThan(2);
    const chains = [...graph]
      .filter(([file]) => /[\\/](render|formula)\.ts$/.test(file))
      .map(([, chain]) => chain);
    expect(chains).toEqual([]);
  });
});

describe("escapeHtml (ARQ-33)", () => {
  it("escapes the five characters, in one leaf module", () => {
    expect(escapeHtml(`<a href="x">Tom & 'Jerry'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;",
    );
    // No imports: escaping never pulls a renderer in.
    expect(reached("shared/utils/content/escapeHtml.ts").size).toBe(1);
  });

  it("is the one copy the renderer, the formulas and the emails use", () => {
    for (const file of [
      "shared/utils/content/render.ts",
      "shared/utils/content/formula.ts",
      "server/utils/notifications/template.ts",
    ]) {
      const source = readFileSync(join(root, file), "utf8");
      expect(source, file).not.toMatch(/function escapeHtml\(/);
    }
  });
});
