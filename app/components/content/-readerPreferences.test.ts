import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const app = join(process.cwd(), "app");
const read = (path: string) => readFileSync(join(app, path), "utf8");

describe("what the reader reads follows the reader's preferences", () => {
  const css = read("assets/css/main.css");

  it("the content's headings and header cells take the reading font (ACC-ENM-11)", () => {
    expect(css).toMatch(
      /\.rich-text \[data-cx-level\] \{[^}]*font-family: var\(--user-content-font\);/,
    );
    expect(css).toMatch(
      /:is\(\.rich-text, \.content-editor\) th \{[^}]*font-family: var\(--user-content-font\);/,
    );
  });

  it("provenance reads on the burgundy bar (ACC-ENM-12)", () => {
    expect(css).toMatch(
      /\.rich-text :is\(\[data-cx-level="1"\], th:not\(\[class\*="cx-fill-"\]\)\) \{\s*--cx-prov-0: #60a5fa;/,
    );
  });

  it("a header cell with a fill keeps the page's provenance palette (ACC-ENM-12)", () => {
    // A light fill (beige, light grey) would not read the bar's lighter hues.
    expect(css).not.toMatch(/\.rich-text :is\(\[data-cx-level="1"\], th\) \{/);
  });

  it("a long link in a justification breaks (ACC-ENM-18)", () => {
    expect(css).toMatch(/\.content-font \{[^}]*overflow-wrap: break-word;/);
  });

  it("every justification is Spanish, in the reading font (ACC-ENM-11, ACC-ENM-16)", () => {
    for (const path of [
      "components/amendment/Detail.vue",
      "components/amendment/Summary.vue",
      "components/live-view/AmendmentSummary.vue",
      "components/proponent-review/AmendmentStep.vue",
      "components/review/AmendmentCard.vue",
      "components/session/AmendmentCard.vue",
      "components/session/NowAmendment.vue",
      "components/transactional/RevisionPanel.vue",
      "pages/asambleas/[assembly]/documentos/[document]/consolidado.vue",
    ]) {
      const source = read(path);
      expect(source, path).toContain(':lang="CONTENT_LANG"');
      expect(source, path).toContain("content-font");
    }
  });
});
