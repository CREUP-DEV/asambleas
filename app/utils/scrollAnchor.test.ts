import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { anchorAt, applyScrollAnchor, scrollTopFor } from "./scrollAnchor";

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

  // [where the anchor is applied, where the ContentView is drawn]: the
  // projection's page draws the text, useProjectionMesaPosition applies the
  // Mesa's anchor.
  it.each([
    [
      "app/components/live-view/DocumentWindow.vue",
      "app/components/live-view/DocumentWindow.vue",
    ],
    [
      "app/composables/projection/useProjectionMesaPosition.ts",
      "app/pages/proyeccion/[assembly].vue",
    ],
  ])("%s applies its anchor again on redrawn (%s)", (anchorPath, viewPath) => {
    expect(read(anchorPath)).toContain("applyScrollAnchor(");
    const views = [...read(viewPath).matchAll(/<ContentView\b[^>]*>/g)];
    expect(views.length).toBeGreaterThan(0);
    for (const [tag] of views) expect(tag).toMatch(/@redrawn="\w+"/);
  });

  it("no other file applies an anchor without being listed above", () => {
    const users = ["app/components", "app/pages", "app/composables"].flatMap(
      (dir) =>
        readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
          .filter(
            (file) =>
              file.endsWith(".vue") ||
              (file.endsWith(".ts") && !file.endsWith(".test.ts")),
          )
          .map((file) => `${dir}/${file.replaceAll("\\", "/")}`)
          .filter((file) => read(file).includes("applyScrollAnchor(")),
    );
    expect(users.sort()).toEqual([
      "app/components/live-view/DocumentWindow.vue",
      "app/composables/projection/useProjectionMesaPosition.ts",
    ]);
  });
});

/**
 * Just enough of the DOM for applyScrollAnchor: elements with a parent, the
 * two data attributes it reads, a box and a scroll (the tests run in Node).
 */
interface FakeElement {
  dataset: { blockId?: string; page?: string };
  parentElement: FakeElement | null;
  top: number;
  height: number;
  measured: number;
  matches: (selector: string) => boolean;
  getBoundingClientRect: () => { top: number; height: number };
}

function fakeElement(
  dataset: FakeElement["dataset"],
  parent: FakeElement | null,
  top = 0,
  height = 0,
): FakeElement {
  const element: FakeElement = {
    dataset,
    parentElement: parent,
    top,
    height,
    measured: 0,
    matches: (selector) =>
      selector === "[data-block-id]"
        ? element.dataset.blockId !== undefined
        : element.dataset.page !== undefined,
    getBoundingClientRect: () => {
      element.measured += 1;
      return { top: element.top, height: element.height };
    },
  };
  return element;
}

describe("applyScrollAnchor", () => {
  const box = fakeElement({}, null);
  const outer = fakeElement({ blockId: "a" }, box, 100, 200);
  const nested = fakeElement({ blockId: "b" }, outer, 150, 20);
  const other = fakeElement({ blockId: "c" }, box, 300, 100);
  const all = [outer, nested, other];
  let scrolledTo: number | null = null;
  const scope = Object.assign(box, {
    scrollTop: 40,
    querySelectorAll: (selector: string) => {
      const id = /data-block-id="([^"]*)"/.exec(selector)?.[1];
      return id === undefined
        ? all
        : all.filter((element) => element.dataset.blockId === id);
    },
    scrollTo: ({ top }: { top: number }) => {
      scrolledTo = top;
    },
  });
  (globalThis as { CSS?: unknown }).CSS ??= {
    escape: (value: string) => value,
  };

  it("measures only the block it goes to", () => {
    scrolledTo = null;
    const ok = applyScrollAnchor(scope as unknown as HTMLElement, {
      block: "c",
      offset: 0.5,
    });
    expect(ok).toBe(true);
    // 300 below the box's top (0), 40 already scrolled, half of 100 in.
    expect(scrolledTo).toBe(390);
    expect(other.measured).toBe(1);
    expect(outer.measured).toBe(0);
  });

  it("never goes to a block inside another, as reading never gives one", () => {
    scrolledTo = null;
    expect(
      applyScrollAnchor(scope as unknown as HTMLElement, {
        block: "b",
        offset: 0,
      }),
    ).toBe(false);
    expect(
      applyScrollAnchor(scope as unknown as HTMLElement, {
        block: "x",
        offset: 0,
      }),
    ).toBe(false);
    expect(scrolledTo).toBeNull();
  });
});
