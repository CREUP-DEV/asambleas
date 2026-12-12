import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { motionScrollBehavior, prefersReducedMotion } from "./motion";

function stubReduce(reduce: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduce && query === "(prefers-reduced-motion: reduce)",
  }));
}

describe("motion (ARQ-36)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("glides unless the reader asked for less motion", () => {
    stubReduce(false);
    expect(prefersReducedMotion()).toBe(false);
    expect(motionScrollBehavior()).toBe("smooth");
    stubReduce(true);
    expect(prefersReducedMotion()).toBe(true);
    expect(motionScrollBehavior()).toBe("auto");
  });

  it("does not glide where there is no matchMedia", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(prefersReducedMotion()).toBe(false);
  });

  it("no component writes a smooth scroll of its own", () => {
    const root = join(process.cwd(), "app");
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(vue|ts)$/.test(name) && !name.endsWith(".test.ts")) {
          files.push(path);
        }
      }
    };
    walk(root);
    // Nothing passes a bare "smooth", and no script asks the media query
    // itself: prefersReducedMotion is the only reader (a CSS @media block
    // inside a .vue style is fine, it changes the design).
    const offenders = files
      .filter((path) =>
        /behavior:\s*"smooth"\s*[,}]/.test(readFileSync(path, "utf8")),
      )
      .map((path) => relative(root, path).replaceAll("\\", "/"));
    expect(offenders).toEqual([]);
    const ownQuery = files
      .filter((path) => !path.endsWith(join("utils", "motion.ts")))
      .filter((path) =>
        /matchMedia\?*\.?\(\s*["']\(prefers-reduced-motion/.test(
          readFileSync(path, "utf8"),
        ),
      )
      .map((path) => relative(root, path).replaceAll("\\", "/"));
    expect(ownQuery).toEqual([]);
  });
});
