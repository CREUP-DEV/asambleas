/**
 * The pure half of a rule lives in a module that loads no database, neither
 * directly nor through another import (ARQ-29, AGENTS.md "Shared Helpers To
 * Prefer"): `server/utils/domain/<area>Rules.ts`, or `shared/utils/` when
 * the client needs it too. This reads the code with the TypeScript parser
 * (no database, nothing imported) and walks each rules module's runtime
 * imports: it is a list of what is allowed, not of what is forbidden,
 * because a database import can arrive through a harmless-looking module
 * (visibility → actor → db). `import type` never counts. And no file of app/
 * imports the server: a rule both sides need goes to shared/.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });

const root = fileURLToPath(new URL("../../../", import.meta.url));
const domainDir = join(root, "server/utils/domain");
const sharedDir = join(root, "shared");
const toRel = (path: string) => relative(root, path).split(sep).join("/");

/**
 * The rules modules: every `*Rules.ts` of domain/, and the pure modules
 * named before the convention (to be renamed when touched).
 */
const PURE_BY_NAME = [
  "reviewState.ts",
  "changes.ts",
  "amendmentDependencies.ts",
  // How the work names an assembly, out of review.ts (2026-12-17): a leaf,
  // so review.ts and workSigning.ts no longer import each other.
  "workRefs.ts",
];

/**
 * Rules modules that still reach something outside the allowed set: the
 * list only shrinks. Each entry says what it reaches. Empty since
 * 2026-12-17: `amendmentRules.ts` no longer refuses (`mainAuthorOrFail`
 * and `evaluateVoteInput` are guards of amendmentContext.ts) and takes its
 * fresh ids from the caller.
 */
const KNOWN_IMPURE: Record<string, string> = {};

function rulesModules(): string[] {
  return readdirSync(domainDir)
    .filter(
      (name) =>
        (name.endsWith("Rules.ts") || PURE_BY_NAME.includes(name)) &&
        !name.endsWith(".test.ts"),
    )
    .map((name) => join(domainDir, name));
}

/** The specifiers a file imports at runtime (type-only imports skipped). */
function runtimeImports(path: string): string[] {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const found: string[] = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.isTypeOnly) continue;
      const bindings = clause?.namedBindings;
      if (
        clause &&
        !clause.name &&
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((element) => element.isTypeOnly)
      ) {
        continue;
      }
      found.push((statement.moduleSpecifier as ts.StringLiteral).text);
    } else if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier &&
      !statement.isTypeOnly
    ) {
      found.push((statement.moduleSpecifier as ts.StringLiteral).text);
    }
  }
  // import("…") anywhere in the file loads at runtime too.
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      found.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The file a local specifier points at, or null for a package. */
function resolveLocal(from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("~~/")) base = join(root, specifier.slice(3));
  else if (specifier.startsWith(".")) base = resolve(dirname(from), specifier);
  else return null;
  for (const candidate of [
    base,
    `${base}.ts`,
    join(base, "index.ts"),
    base.replace(/\.js$/, ".ts"),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  throw new Error(`${toRel(from)}: cannot resolve ${specifier}`);
}

const isShared = (path: string) => path.startsWith(sharedDir + sep);

/**
 * Where a rules module's runtime imports lead that it may not go: a local
 * file outside shared/ and the rules modules, or a package imported by the
 * rules module itself (shared/ may use its own packages, never the server's).
 */
function violations(entry: string, modules: Set<string>): string[] {
  const out = new Set<string>();
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of runtimeImports(file)) {
      const target = resolveLocal(file, specifier);
      if (target === null) {
        const serverPackage =
          /^(?:h3|pg|dotenv|drizzle-orm|better-auth|pg-boss|nitropack)(?:\/|$)/;
        if (modules.has(file) || serverPackage.test(specifier)) {
          out.add(`${toRel(file)} → ${specifier}`);
        }
        continue;
      }
      if (isShared(target) || modules.has(target)) {
        queue.push(target);
      } else {
        out.add(`${toRel(file)} → ${toRel(target)}`);
      }
    }
  }
  return [...out].sort();
}

function files(dir: string, test: (name: string) => boolean): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "node_modules" ? [] : files(path, test);
    }
    return test(name) ? [path] : [];
  });
}

describe("pure rules modules (ARQ-29)", () => {
  const modules = rulesModules();
  const moduleSet = new Set(modules);

  it("finds the rules modules", () => {
    expect(modules.map(toRel)).toEqual(
      expect.arrayContaining([
        "server/utils/domain/actorRules.ts",
        "server/utils/domain/amendmentRules.ts",
        "server/utils/domain/reviewState.ts",
        "server/utils/domain/speakersRules.ts",
        "server/utils/domain/workRefs.ts",
      ]),
    );
  });

  it.each(modules.map((path) => [toRel(path), path]))(
    "%s imports at runtime only shared/ and other rules modules",
    (_name, path) => {
      const found = violations(path, moduleSet);
      if (KNOWN_IMPURE[basename(path)]) {
        expect(found, "fixed: remove it from KNOWN_IMPURE").not.toEqual([]);
      } else {
        expect(found).toEqual([]);
      }
    },
  );

  it("lists in KNOWN_IMPURE only modules that exist", () => {
    const names = modules.map((path) => basename(path));
    for (const name of Object.keys(KNOWN_IMPURE)) {
      expect(names).toContain(name);
    }
  });
});

/**
 * app/ files that still import the server: the list only shrinks. The
 * review test checks the client's approval warnings against the server's
 * `computeApprovalWarnings` (amendments.ts), which belongs in shared/.
 */
const APP_STILL_IMPORTING_SERVER = [
  "app/components/proponent-review/-review.test.ts",
];

describe("app/ never imports the server (ARQ-29)", () => {
  it("has no import of ~~/server or of a relative server/ path", () => {
    const offenders = files(join(root, "app"), (name) =>
      /\.(?:ts|vue)$/.test(name),
    ).filter((path) =>
      /(?:from\s+|import\s*\(\s*|vi\.mock\(\s*)["'](?:~~\/server\/|(?:\.\.\/)+server\/)/.test(
        readFileSync(path, "utf8"),
      ),
    );
    expect(offenders.map(toRel).sort()).toEqual(
      [...APP_STILL_IMPORTING_SERVER].sort(),
    );
  });
});

/**
 * Import cycles in server/utils (ARQ-39): the runtime imports (type-only
 * ones skipped) form no cycle but the known ones below, which only shrink.
 * A cycle works today only because no module uses an imported value while
 * it loads; a top-level constant built from one would fail by bundle order.
 */
const KNOWN_CYCLES: { name: string; members: RegExp }[] = [
  // The partition of amendments.ts (MAN-11) and the document modules it
  // still reaches back from.
  {
    name: "amendments",
    members:
      /^server\/utils\/domain\/(?:amendment[A-Za-z]*|documents|documentImages|lateOnExtension)\.ts$/,
  },
  // requireAnyPermission builds the request's Actor; buildActor reads the
  // permissions.
  {
    name: "rbac-actor",
    members: /^server\/utils\/(?:auth\/rbac|domain\/actor)\.ts$/,
  },
];

/** The strongly connected components (two files or more) of the graph. */
function cycles(graph: Map<string, string[]>): string[][] {
  let next = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const found: string[][] = [];
  const visit = (node: string): void => {
    index.set(node, next);
    low.set(node, next);
    next += 1;
    stack.push(node);
    onStack.add(node);
    for (const target of graph.get(node) ?? []) {
      if (!index.has(target)) {
        visit(target);
        low.set(node, Math.min(low.get(node)!, low.get(target)!));
      } else if (onStack.has(target)) {
        low.set(node, Math.min(low.get(node)!, index.get(target)!));
      }
    }
    if (low.get(node) === index.get(node)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      if (component.length > 1) found.push(component.map(toRel).sort());
    }
  };
  for (const node of graph.keys()) if (!index.has(node)) visit(node);
  return found;
}

describe("no import cycle in server/utils (ARQ-39)", () => {
  const utils = files(
    join(root, "server/utils"),
    (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
  );
  const graph = new Map(
    utils.map((path) => [
      path,
      runtimeImports(path)
        .map((specifier) => resolveLocal(path, specifier))
        .filter((target): target is string => target !== null)
        .filter((target) => target.startsWith(join(root, "server/utils"))),
    ]),
  );
  const found = cycles(graph);

  it("has only the known cycles", () => {
    const unknown = found.filter(
      (component) =>
        !KNOWN_CYCLES.some(({ members }) =>
          component.every((path) => members.test(path)),
        ),
    );
    expect(unknown).toEqual([]);
  });

  it("still has each known cycle (fixed: remove it from KNOWN_CYCLES)", () => {
    for (const { name, members } of KNOWN_CYCLES) {
      expect(
        found.some((component) =>
          component.every((path) => members.test(path)),
        ),
        name,
      ).toBe(true);
    }
  });

  it("keeps review.ts and workSigning.ts apart", () => {
    const review = join(domainDir, "review.ts");
    const workSigning = join(domainDir, "workSigning.ts");
    expect(graph.get(workSigning)).not.toContain(review);
    expect(
      found.some((component) =>
        component.includes("server/utils/domain/review.ts"),
      ),
    ).toBe(false);
  });
});
