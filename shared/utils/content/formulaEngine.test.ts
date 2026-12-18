import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** The modules a file imports at load (no `import type`, no `import()`). */
function staticImports(file: string): string[] {
  const source = readFileSync(file, "utf8");
  return [
    ...source.matchAll(/^import\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gms),
  ].map((match) => match[1]!);
}

/** Every package `entry` reaches statically, each with how it got there. */
function packagesReached(entry: string): Map<string, string> {
  const start = join(root, entry);
  const seen = new Map([[start, entry]]);
  const packages = new Map<string, string>();
  const pending = [start];
  while (pending.length > 0) {
    const file = pending.pop()!;
    for (const specifier of staticImports(file)) {
      if (!specifier.startsWith(".")) {
        packages.set(specifier, `${seen.get(file)} -> ${specifier}`);
        continue;
      }
      const target = resolve(dirname(file), `${specifier}.ts`);
      if (!existsSync(target) || seen.has(target)) continue;
      const step = relative(root, target).replaceAll("\\", "/");
      seen.set(target, `${seen.get(file)} -> ${step}`);
      pending.push(target);
    }
  }
  return packages;
}

// Each test gets formula.ts afresh: whether Temml is loaded is module state.
async function freshFormula() {
  vi.resetModules();
  return import("./formula");
}

afterEach(() => {
  vi.doUnmock("temml");
  vi.resetModules();
});

describe("Temml on demand", () => {
  // Temml is some 67 KB gz: every page that shows a text, or only reads
  // blockLabels (then in render.ts), downloaded it, whether or not the text held
  // a formula.
  it.each([
    "shared/utils/content/render.ts",
    "shared/utils/content/formula.ts",
  ])("%s does not import Temml statically", (entry) => {
    expect(packagesReached(entry).get("temml")).toBeUndefined();
  });

  it("shows a formula as its source until Temml loads, and does not keep it", async () => {
    const { isFormulaEngineLoaded, loadFormulaEngine, renderFormula } =
      await freshFormula();
    expect(isFormulaEngineLoaded()).toBe(false);
    expect(renderFormula("a<b", true)).toBe(
      '<div class="cx-formula cx-formula-pending"><code class="cx-formula-source">a&lt;b</code></div>',
    );
    expect(renderFormula("x_{i}", false)).toBe(
      '<code class="cx-formula-source cx-formula-pending">x_{i}</code>',
    );
    await loadFormulaEngine();
    expect(isFormulaEngineLoaded()).toBe(true);
    // Drawn now: the source shown while loading was not cached.
    expect(renderFormula("x_{i}", false)).toMatch(/^<math[\s>]/);
    expect(renderFormula("a<b", true)).toMatch(
      /^<div class="cx-formula"><math/,
    );
  });

  it("starts loading Temml when asked to draw a formula", async () => {
    const { isFormulaEngineLoaded, loadFormulaEngine, renderFormula } =
      await freshFormula();
    renderFormula("\\frac{a}{b}", true);
    await loadFormulaEngine();
    expect(isFormulaEngineLoaded()).toBe(true);
  });

  it("does not load Temml for an empty or overlong formula", async () => {
    const { FORMULA_MAX_LENGTH, isFormulaEngineLoaded, renderFormula } =
      await freshFormula();
    expect(renderFormula(" ", true)).toBe('<div class="cx-formula"></div>');
    expect(renderFormula("x".repeat(FORMULA_MAX_LENGTH + 1), false)).toContain(
      "cx-formula-source",
    );
    expect(isFormulaEngineLoaded()).toBe(false);
  });

  it("keeps the source when Temml fails to load, and tries again", async () => {
    vi.resetModules();
    vi.doMock("temml", () => {
      throw new Error("chunk failed");
    });
    const failing = await import("./formula");
    await expect(failing.loadFormulaEngine()).rejects.toThrow();
    expect(failing.isFormulaEngineLoaded()).toBe(false);
    expect(failing.renderFormula("x_{i}", false)).toContain(
      "cx-formula-pending",
    );
    // The failed load is forgotten: the next one reaches Temml.
    vi.doUnmock("temml");
    await failing.loadFormulaEngine().catch(() => {});
    await failing.loadFormulaEngine();
    expect(failing.isFormulaEngineLoaded()).toBe(true);
    expect(failing.renderFormula("x_{i}", false)).toMatch(/^<math[\s>]/);
  });
});
