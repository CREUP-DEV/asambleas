import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { anchorAt, scrollTopFor } from "./scrollAnchor";

const TARGETS = [
  { key: "a", top: 0, height: 100 },
  { key: "b", top: 100, height: 200 },
  { key: "c", top: 300, height: 50 },
];

describe("anchorAt", () => {
  it("takes the block at the top of the view and how far into it", () => {
    expect(anchorAt(TARGETS, 0)).toEqual({ key: "a", offset: 0 });
    expect(anchorAt(TARGETS, 50)).toEqual({ key: "a", offset: 0.5 });
    expect(anchorAt(TARGETS, 150)).toEqual({ key: "b", offset: 0.25 });
  });

  it("moves on once a block is all above the view", () => {
    expect(anchorAt(TARGETS, 100)).toEqual({ key: "b", offset: 0 });
  });

  it("stays on the last block past the end, and is null with none", () => {
    expect(anchorAt(TARGETS, 900)).toEqual({ key: "c", offset: 1 });
    expect(anchorAt([], 0)).toBeNull();
  });
});

describe("scrollTopFor", () => {
  it("puts the same part of the block at the top, whatever its size", () => {
    expect(scrollTopFor({ key: "b", top: 400, height: 800 }, 0.25)).toBe(600);
    expect(scrollTopFor({ key: "a", top: 0, height: 100 }, 2)).toBe(100);
  });
});

// Temml loads on demand (formula.ts), so a text with formulas is drawn twice:
// first with their sources, then with MathML, and its blocks change height
// under a position already applied. ContentView says so (`redrawn`), and
// every screen that puts a ContentView at an anchor applies it again then.
describe("anchors over a text drawn again", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const read = (path: string) => readFileSync(join(root, path), "utf8");

  it("ContentView emits redrawn once Temml has drawn the formulas", () => {
    const source = read("app/components/content/ContentView.vue");
    expect(source).toMatch(
      /formulaEngineLoaded\.value = true;[\s\S]{0,200}nextTick\(\(\) => emit\("redrawn"\)\)/,
    );
  });

  it.each([
    "app/components/live-view/DocumentWindow.vue",
    "app/pages/proyeccion/[assembly].vue",
  ])("%s applies its anchor again on redrawn", (path) => {
    const source = read(path);
    expect(source).toContain("applyScrollAnchor(");
    const views = [...source.matchAll(/<ContentView\b[^>]*>/g)];
    expect(views.length).toBeGreaterThan(0);
    for (const [tag] of views) expect(tag).toMatch(/@redrawn="\w+"/);
  });

  it("no other file applies an anchor without being listed above", () => {
    const users = ["app/components", "app/pages"].flatMap((dir) =>
      readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".vue"))
        .map((file) => `${dir}/${file.replaceAll("\\", "/")}`)
        .filter((file) => read(file).includes("applyScrollAnchor(")),
    );
    expect(users.sort()).toEqual([
      "app/components/live-view/DocumentWindow.vue",
      "app/pages/proyeccion/[assembly].vue",
    ]);
  });
});
