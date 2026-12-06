import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * The routes read on every text and every download stay off the export
 * stack (ARR-1, after 29b61af): Nitro loads a route's chunk with its first
 * request, and a static import of the PDF builder, the fonts, MathJax, docx
 * or linkedom from it puts them in the main process's heap for good. This
 * walks each route's static imports (relative paths and Nuxt's `~~/` and
 * `~/` aliases, never `import type` nor `import()`) and refuses those
 * packages and modules.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Packages only the export code may load, through `import()`. */
const HEAVY_PACKAGES = [
  "docx",
  "fontkit",
  "linkedom",
  "mathjax-full",
  "temml",
  "sharp",
  "pdfmake",
  "pdfkit",
];

/** Modules of the export code, which import those packages. */
const HEAVY_MODULES = [
  "server/utils/export/pdfBuilder.ts",
  "server/utils/export/assets.ts",
  "server/utils/export/content.ts",
  "server/utils/export/formulaSvg.ts",
  "server/utils/export/formulaDocx.ts",
  "server/utils/export/docxWriter.ts",
  "server/utils/export/pdfRender.ts",
  "server/utils/export/package/build.ts",
  "server/utils/export/package/documentPdf.ts",
];

const EXTENSIONS = [".ts", ".mts", ".js", ".mjs", ".json"];

function resolveFile(base: string): string | null {
  const candidates = [
    base,
    ...EXTENSIONS.map((extension) => base + extension),
    ...EXTENSIONS.map((extension) => join(base, `index${extension}`)),
  ];
  return (
    candidates.find(
      (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
    ) ?? null
  );
}

/** A module's file, or the package it names (`pkg:<name>`). */
function resolveSpecifier(from: string, specifier: string): string | null {
  if (specifier.startsWith("node:")) return null;
  if (specifier.startsWith(".")) {
    return resolveFile(resolve(dirname(from), specifier));
  }
  if (specifier.startsWith("~~/")) {
    return resolveFile(join(root, specifier.slice(3)));
  }
  if (specifier.startsWith("~/")) {
    return resolveFile(join(root, "app", specifier.slice(2)));
  }
  if (specifier.startsWith("#")) return `pkg:${specifier}`;
  const parts = specifier.split("/");
  const name = specifier.startsWith("@")
    ? parts.slice(0, 2).join("/")
    : parts[0];
  return `pkg:${name}`;
}

/**
 * The specifiers a module imports at load: no `import type` nor
 * `export type`, no `import()`. `import { type X }` counts: under
 * `verbatimModuleSyntax` it is left as `import {} from`, which loads the
 * module. Each file is parsed once for all the tests.
 */
const importsByFile = new Map<string, string[]>();

function staticImports(file: string): string[] {
  const cached = importsByFile.get(file);
  if (cached) return cached;
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );
  const specifiers: string[] = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (
        !statement.importClause?.isTypeOnly &&
        ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        specifiers.push(statement.moduleSpecifier.text);
      }
    } else if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      specifiers.push(statement.moduleSpecifier.text);
    }
  }
  importsByFile.set(file, specifiers);
  return specifiers;
}

/**
 * Imports the bundle drops, by importer and imported module. The server
 * reads only `isSafeHref` from the shared renderer (`shared/utils/schemas`),
 * so Rollup leaves out its formulas and temml: on the e8d66b5 build temml
 * sits only in the package's chunk. The `nitro.mjs` check of AGENTS.md
 * («Boot memory») covers it.
 */
const DROPPED_IMPORTS: [string, string][] = [
  ["shared/utils/content/render.ts", "shared/utils/content/formula.ts"],
];
const DROPPED = DROPPED_IMPORTS.map(
  ([from, to]) => `${join(root, from)}>${join(root, to)}`,
);

/** Every module and package a file reaches, each with how it got there. */
function staticGraph(entry: string): Map<string, string[]> {
  const start = join(root, entry);
  const reached = new Map<string, string[]>([[start, [start]]]);
  const pending = [start];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (!/\.(m?ts|m?js)$/.test(file)) continue;
    const chain = reached.get(file)!;
    for (const specifier of staticImports(file)) {
      const target = resolveSpecifier(file, specifier);
      if (target === null || reached.has(target)) continue;
      if (DROPPED.includes(`${file}>${target}`)) continue;
      reached.set(target, [...chain, target]);
      if (!target.startsWith("pkg:")) pending.push(target);
    }
  }
  return reached;
}

function show(chain: string[]): string {
  return chain
    .map((step) =>
      step.startsWith("pkg:")
        ? step.slice(4)
        : relative(root, step).replaceAll("\\", "/"),
    )
    .join(" -> ");
}

/** The chains that reach a heavy package or module. */
function heavyChains(entry: string): string[] {
  const heavyFiles = new Set(HEAVY_MODULES.map((module) => join(root, module)));
  const found: string[] = [];
  for (const [target, chain] of staticGraph(entry)) {
    const isHeavy = target.startsWith("pkg:")
      ? HEAVY_PACKAGES.includes(target.slice(4))
      : heavyFiles.has(target);
    if (isHeavy) found.push(show(chain));
  }
  return found.sort();
}

function reaches(entry: string, module: string): boolean {
  const target = module.startsWith("pkg:") ? module : join(root, module);
  return staticGraph(entry).has(target);
}

const PAGES_ROUTE =
  "server/api/assemblies/[assembly]/documents/[document]/pages.get.ts";
const DOWNLOAD_ROUTE =
  "server/api/assemblies/[assembly]/package/download.get.ts";

// The walk parses every module the package build reaches with TypeScript:
// some 3 s alone, ten times that on a loaded machine (pnpm verify beside
// deploy.sh's image build), so the timeout leaves room for that.
describe("routes kept off the export stack", { timeout: 120_000 }, () => {
  it("finds the export stack where it is (the walk itself works)", () => {
    expect(heavyChains("server/utils/export/package/build.ts")).toEqual(
      expect.arrayContaining([
        expect.stringContaining("server/utils/export/pdfBuilder.ts"),
        expect.stringMatching(/ -> docx$/),
      ]),
    );
    expect(reaches(PAGES_ROUTE, "server/utils/export/pageKeys.ts")).toBe(true);
    expect(reaches(DOWNLOAD_ROUTE, "server/utils/export/package/zip.ts")).toBe(
      true,
    );
    expect(reaches(DOWNLOAD_ROUTE, "pkg:jszip")).toBe(true);
  });

  it("reads a text's pages without the PDF builder or the fonts", () => {
    expect(heavyChains(PAGES_ROUTE)).toEqual([]);
    expect(reaches(PAGES_ROUTE, "pkg:jszip")).toBe(false);
  });

  it("streams the package without the code that builds it", () => {
    expect(heavyChains(DOWNLOAD_ROUTE)).toEqual([]);
  });
});
