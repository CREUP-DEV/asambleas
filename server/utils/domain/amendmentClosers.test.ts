/**
 * Guard of the closing rule for amendments (AGENTS.md, "replaceSources" and
 * "closeTransactionalsOver"): every exported server function that writes a
 * closed status to `amendments` (anything but draft or submitted, through
 * `.update(amendments).set({ status })`) also calls closeDependents,
 * replaceSources or closeTransactionalsOver, itself or through a function of
 * the same module, so the transactionals over what it closes close too and
 * the competing ones lapse. A writer that cannot leave anything open over
 * what it closes is named in UNCLOSED_WRITERS with the reason.
 *
 * It reads the source with the TypeScript parser (no type checker, no
 * database): a static call graph inside each module, so a closer reached only
 * through another module does not count. MAN-3, first step; the SQL itself
 * still needs tests with a database.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const domainDir = fileURLToPath(new URL(".", import.meta.url));

const CLOSERS = new Set([
  "closeDependents",
  "replaceSources",
  "closeTransactionalsOver",
]);
/** Statuses that leave an amendment open: writing them closes nothing. */
const OPEN_STATUSES = new Set(["draft", "submitted"]);

/**
 * Exported writers of a closed status that call no closer, as
 * `<module>#<function>`, each with why nothing can stay open over it.
 */
const UNCLOSED_WRITERS: Record<string, string> = {
  "amendments.ts#declareInadmissibleOnReview":
    "one never validated is private and a returned one a draft, so no transactional builds on them; one validated is refused while a transactional groups it (assertValidationReopenable)",
  "documents.ts#recordFinalVote":
    "lapses only amendments never validated (lapseUnvalidated), which cannot be the sources of a transactional",
};

interface FunctionFacts {
  exported: boolean;
  /** Writes a closed status to `amendments` in its own body. */
  writes: boolean;
  /** Plain calls by name, which the graph follows inside the module. */
  calls: Set<string>;
}

function isAmendmentsUpdate(node: ts.Node): boolean {
  if (!ts.isCallExpression(node)) return false;
  const [table] = node.arguments;
  return (
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "update" &&
    node.arguments.length === 1 &&
    table !== undefined &&
    ts.isIdentifier(table) &&
    table.text === "amendments"
  );
}

/** A `.set(...)` that may close: a status other than draft or submitted. */
function setsClosedStatus(set: ts.CallExpression): boolean {
  const [values] = set.arguments;
  // Values built elsewhere: counted as a closing write, to be safe.
  if (!values || !ts.isObjectLiteralExpression(values)) return true;
  return values.properties.some((property) => {
    if (ts.isShorthandPropertyAssignment(property)) {
      return property.name.text === "status";
    }
    if (!ts.isPropertyAssignment(property)) return false;
    if (property.name.getText() !== "status") return false;
    const value = property.initializer;
    return !(ts.isStringLiteral(value) && OPEN_STATUSES.has(value.text));
  });
}

function functionFacts(source: string): Map<string, FunctionFacts> {
  const file = ts.createSourceFile(
    "module.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const facts = new Map<string, FunctionFacts>();
  const isExported = (node: ts.Declaration) =>
    (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0;
  const add = (name: string, exported: boolean, body: ts.Node) => {
    const fact: FunctionFacts = { exported, writes: false, calls: new Set() };
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isIdentifier(callee)) fact.calls.add(callee.text);
        if (
          ts.isPropertyAccessExpression(callee) &&
          callee.name.text === "set" &&
          isAmendmentsUpdate(callee.expression) &&
          setsClosedStatus(node)
        ) {
          fact.writes = true;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(body);
    facts.set(name, fact);
  };
  for (const statement of file.statements) {
    if (
      ts.isFunctionDeclaration(statement) &&
      statement.name &&
      statement.body
    ) {
      add(statement.name.text, isExported(statement), statement.body);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const init = declaration.initializer;
        if (
          ts.isIdentifier(declaration.name) &&
          init &&
          (ts.isArrowFunction(init) || ts.isFunctionExpression(init))
        ) {
          // The declaration's flags include its statement's `export`.
          add(declaration.name.text, isExported(declaration), init.body);
        }
      }
    }
  }
  return facts;
}

/** The module's exported closing writers, and those that reach no closer. */
function closingWriters(source: string): {
  writers: string[];
  unclosed: string[];
} {
  const facts = functionFacts(source);
  const reaches = (start: string, test: (name: string) => boolean) => {
    const seen = new Set<string>();
    const walk = (name: string): boolean => {
      if (seen.has(name)) return false;
      seen.add(name);
      if (test(name)) return true;
      const fact = facts.get(name);
      return fact ? [...fact.calls].some(walk) : false;
    };
    return walk(start);
  };
  const writers: string[] = [];
  const unclosed: string[] = [];
  for (const [name, fact] of facts) {
    // The closers write closed statuses themselves.
    if (!fact.exported || CLOSERS.has(name)) continue;
    if (!reaches(name, (callee) => facts.get(callee)?.writes === true)) {
      continue;
    }
    writers.push(name);
    if (!reaches(name, (callee) => CLOSERS.has(callee))) unclosed.push(name);
  }
  return { writers, unclosed };
}

/** The domain modules that update `amendments`, tests left out. */
function writerModules(): { name: string; source: string }[] {
  return readdirSync(domainDir)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => ({
      name,
      source: readFileSync(join(domainDir, name), "utf8"),
    }))
    .filter(({ source }) => /\.update\(\s*amendments\s*\)/.test(source));
}

describe("closing an amendment", () => {
  const modules = writerModules();
  const scanned = modules.map(({ name, source }) => ({
    name,
    ...closingWriters(source),
  }));

  it("finds the writers", () => {
    const amendments = scanned.find((entry) => entry.name === "amendments.ts");
    expect(amendments?.writers).toEqual(
      expect.arrayContaining([
        "withdrawAmendment",
        "decideAmendmentAdmission",
        "applyAmendmentOutcome",
        "recordAmendmentAcceptance",
      ]),
    );
  });

  it("always closes what depends on it", () => {
    const unclosed = scanned.flatMap(({ name, unclosed }) =>
      unclosed.map((fn) => `${name}#${fn}`),
    );
    expect(unclosed.sort()).toEqual(Object.keys(UNCLOSED_WRITERS).sort());
  });

  it("notices a writer that forgets the closers", () => {
    const source = `
      import { amendments } from "../../db/schema";
      async function lapse(tx, id) {
        await tx.update(amendments).set({ status: "lapsed" }).where(id);
      }
      async function closeOver(tx, ctx, closed) {
        await closeDependents(tx, ctx, [], [], closed);
      }
      export async function withClosure(tx, ctx, id) {
        await lapse(tx, id);
        await closeOver(tx, ctx, [id]);
      }
      export async function withoutClosure(tx, id) {
        await lapse(tx, id);
      }
      export async function reopen(tx, id) {
        await tx.update(amendments).set({ status: "submitted" }).where(id);
      }
      export async function decide(tx, status, id) {
        await tx.update(amendments).set({ status }).where(id);
      }
    `;
    expect(closingWriters(source)).toEqual({
      writers: ["withClosure", "withoutClosure", "decide"],
      unclosed: ["withoutClosure", "decide"],
    });
  });
});
