import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Text read in full keeps the editor's measure (AGENTS.md, E-040): the
 * readers mark the box of their text `reading-measure`, and main.css works
 * out the 70ch on `.rich-text` inside it, never on `.rich-text` alone, so
 * the projection, the live view and the console keep their own widths.
 */
const appDir = fileURLToPath(new URL("../..", import.meta.url));

const read = (path: string): string => readFileSync(join(appDir, path), "utf8");

describe("the readers' measure", () => {
  it("is worked out on .rich-text inside a reading box only", () => {
    const css = read("assets/css/main.css");
    expect(css).toMatch(
      /\.reading-measure \.rich-text \{\s*--content-measure: 70ch;/,
    );
    expect(css).not.toMatch(/(^|\})\s*\.rich-text\s*\{[^}]*--content-measure/m);
  });

  it("is kept by the item reader, the document and the consolidated", () => {
    for (const path of [
      "components/agenda/ItemReader.vue",
      "pages/asambleas/[assembly]/documentos/[document]/index.vue",
      "pages/asambleas/[assembly]/documentos/[document]/consolidado.vue",
    ]) {
      expect(read(path), path).toContain("reading-measure");
    }
  });

  it("is never set in the projection or the live view", () => {
    expect(read("pages/proyeccion/[assembly].vue")).not.toContain(
      "reading-measure",
    );
    const liveView = join(appDir, "components/live-view");
    const files = readdirSync(liveView).filter((name) =>
      /\.(vue|ts)$/.test(name),
    );
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      expect(readFileSync(join(liveView, name), "utf8"), name).not.toContain(
        "reading-measure",
      );
    }
  });
});
