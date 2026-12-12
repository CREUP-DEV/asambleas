import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A modal's buttons wrap to a second line on a narrow phone instead of
 * leaving the screen (ARQ-25): a footer that lines its buttons up at the
 * end, by class or through `:ui`, carries `flex-wrap`.
 */
describe("modal footers wrap (ARQ-25)", () => {
  it("no footer lines its buttons up at the end without flex-wrap", () => {
    const root = join(process.cwd(), "app");
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith(".vue")) files.push(path);
      }
    };
    walk(root);
    const offenders = files.flatMap((path) => {
      const source = readFileSync(path, "utf8");
      const classFooter =
        /<template #footer>\s*<div\b[^>]*\bclass="(?![^"]*\bflex-(?:wrap|col)\b)[^"]*\bjustify-end\b[^"]*"/;
      const uiFooter =
        /footer:\s*'(?![^']*\bflex-(?:wrap|col)\b)[^']*\bjustify-end\b[^']*'/;
      return classFooter.test(source) || uiFooter.test(source)
        ? [relative(process.cwd(), path)]
        : [];
    });
    expect(offenders).toEqual([]);
  });
});
