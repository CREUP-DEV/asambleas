import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_LOCALE } from "~~/shared/constants/locales";
import { isProjectionPath } from "~/composables/shell/newVersion";

/**
 * The projection is always in Spanish, the room's and the official
 * language, whoever opens it (AGENTS.md, ACC-7): its page exists only in
 * the default locale, and no link puts a language prefix in front of it.
 */
const appDir = fileURLToPath(new URL("../..", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(vue|ts)$/.test(entry.name) && !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });
}

const read = (path: string): string => readFileSync(join(appDir, path), "utf8");

describe("the projection's language", () => {
  it("exists only in the default locale", () => {
    // Page meta is read when building, so the page writes a literal.
    const match = read("pages/proyeccion/[assembly].vue").match(
      /i18n:\s*\{\s*locales:\s*\[\s*"([a-z]+)"\s*\]\s*\}/,
    );
    expect(match?.[1]).toBe(DEFAULT_LOCALE);
  });

  it("is never linked through localePath", () => {
    const files = sourceFiles(appDir);
    expect(files.length).toBeGreaterThan(100);
    const localized = files
      .filter((path) =>
        /localePath\(\s*(?:projectionPath\(|[`'"]\/proyeccion)/.test(
          readFileSync(path, "utf8"),
        ),
      )
      .map((path) => relative(appDir, path));
    expect(localized).toEqual([]);
    expect(read("composables/assembly/useAssemblySections.ts")).toContain(
      'section.key === "projection" ? path : localePath(path)',
    );
  });

  it("is recognized by its path, with or without a language prefix", () => {
    expect(isProjectionPath("/proyeccion/80-ago")).toBe(true);
    expect(isProjectionPath("/en/proyeccion/80-ago")).toBe(true);
    expect(isProjectionPath("/asambleas/80-ago/sesion")).toBe(false);
  });
});
