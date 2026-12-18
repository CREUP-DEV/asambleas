import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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
    expect(reaches(DOWNLOAD_ROUTE, "pkg:fflate")).toBe(true);
  });

  // fontkit (some 5 MB) only runs in the render process, which draws the
  // band and the watermark (brandOutline.ts): not even the export stack
  // loads it in the app.
  it("keeps fontkit out of the app's export stack", () => {
    const stack = [
      "server/utils/export/package/build.ts",
      "server/utils/export/documentPages.ts",
      "server/utils/domain/agreementsSigning.ts",
      "server/utils/export/worker.ts",
      "server/plugins/jobs.ts",
    ];
    expect(reaches(stack[0]!, "server/utils/export/assets.ts")).toBe(true);
    expect(stack.filter((entry) => reaches(entry, "pkg:fontkit"))).toEqual([]);
  });

  // MathJax (some 7 MB, more with its document and the drawn formulas) only
  // runs in the render process, which draws the formulas (formulaSvg.ts):
  // the app only names its files in bare imports, which the build drops
  // and which keep them among the traced dependencies (pdfRender.ts).
  it("keeps MathJax out of the app's export stack", () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.m?ts$/.test(name) && !/\.test\.m?ts$/.test(name)) {
          const source = ts.createSourceFile(
            path,
            readFileSync(path, "utf8"),
            ts.ScriptTarget.Latest,
            false,
            ts.ScriptKind.TS,
          );
          for (const statement of source.statements) {
            if (
              ts.isImportDeclaration(statement) &&
              ts.isStringLiteral(statement.moduleSpecifier) &&
              statement.moduleSpecifier.text.startsWith("mathjax-full")
            ) {
              const where = relative(root, path).replaceAll("\\", "/");
              found.push(`${where}${statement.importClause ? " binds" : ""}`);
            }
          }
        }
      }
    };
    walk(join(root, "server"));
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found)).toEqual(
      new Set(["server/utils/export/pdfRender.ts"]),
    );
    // The builders still reach the module whose functions draw them.
    expect(
      reaches(
        "server/utils/export/package/build.ts",
        "server/utils/export/formulaSvg.ts",
      ),
    ).toBe(true);
  });

  it("reads a text's pages without the PDF builder or the fonts", () => {
    expect(heavyChains(PAGES_ROUTE)).toEqual([]);
    expect(reaches(PAGES_ROUTE, "pkg:jszip")).toBe(false);
  });

  it("streams the package without the code that builds it", () => {
    expect(heavyChains(DOWNLOAD_ROUTE)).toEqual([]);
    // fflate writes the ZIP (zip.ts); JSZip, heavier, only reads Word files.
    expect(reaches(DOWNLOAD_ROUTE, "pkg:jszip")).toBe(false);
  });

  // IDI-1: a language's file (some 430 KB of interface strings) loads with
  // the first email or export in it (loadExportLabels), never at boot nor
  // with these routes.
  it("loads no locale file at boot nor with these routes", () => {
    const plugins = readdirSync(join(root, "server/plugins"))
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => `server/plugins/${name}`);
    const localeDir = join(root, "i18n/locales");
    const chains = [...plugins, PAGES_ROUTE, DOWNLOAD_ROUTE].flatMap((entry) =>
      [...staticGraph(entry)]
        .filter(([target]) => target.startsWith(localeDir))
        .map(([, chain]) => show(chain)),
    );
    expect(chains).toEqual([]);
    // The walk reaches labels.ts from a boot plugin (notifications, which
    // emails), and sees a locale file where a module imports one (a test of
    // the app's): a static import in labels.ts would be found.
    expect(
      reaches(
        "server/plugins/notifications.ts",
        "server/utils/export/labels.ts",
      ),
    ).toBe(true);
    expect(
      reaches("app/components/shell/-welcome.test.ts", "i18n/locales/es.json"),
    ).toBe(true);
  });

  // nodemailer (some 2.5 MB) loads with the first email (mailer.ts,
  // loadNodemailer), not with the notifications plugin that reaches mailer.ts.
  it("loads nodemailer with the first email, not at boot", () => {
    const plugins = readdirSync(join(root, "server/plugins"))
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => `server/plugins/${name}`);
    expect(
      plugins.filter((plugin) => reaches(plugin, "pkg:nodemailer")),
    ).toEqual([]);
    expect(
      reaches(
        "server/plugins/notifications.ts",
        "server/utils/notifications/mailer.ts",
      ),
    ).toBe(true);
  });
});
