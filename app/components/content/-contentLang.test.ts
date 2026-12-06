import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import type { FragmentBlock } from "~~/shared/utils/content/consolidate";
import { renderAnnotated } from "~~/shared/utils/content/render";
import { CONTENT_LANG, tagUiLabels, uiLanguageTag } from "./-contentLang";

/** A kept block, an insertion, a removal and a change of format after a gap. */
const blocks: FragmentBlock[] = [
  {
    id: "a",
    type: "paragraph",
    segments: [
      { text: "La Asamblea ", source: null },
      { text: "General ", source: "e1" },
      { text: "Ordinaria ", source: "e1", removed: true },
      { text: "se reúne.", source: null },
    ],
    marks: [],
    status: "kept",
    source: null,
  },
  {
    id: "b",
    type: "paragraph",
    segments: [
      { text: "Artículo ", source: null },
      { text: "primero", source: "e2", format: [{ code: "bold_on" }] },
    ],
    marks: [],
    status: "kept",
    source: null,
    gapBefore: true,
  },
];

function rendered(): HTMLElement {
  const html = renderAnnotated(blocks, {
    mode: "diff",
    omitted: "Text left out",
    diffLabels: {
      inserted: "Added:",
      removed: "Removed:",
      formatted: "Format changes:",
      format: () => "becomes bold",
    },
  });
  const { document } = parseHTML(
    `<div class="rich-text cx-content" lang="${CONTENT_LANG}">${html}</div>`,
  );
  return document.querySelector(".cx-content") as unknown as HTMLElement;
}

describe("content language", () => {
  it("names each interface language by its tag, Spanish otherwise", () => {
    expect(uiLanguageTag("en")).toBe("en-GB");
    expect(uiLanguageTag("val")).toBe("ca-ES-valencia");
    expect(uiLanguageTag("es")).toBe("es-ES");
    expect(uiLanguageTag("xx")).toBe("es-ES");
  });

  it("gives the interface's language to the words the render adds", () => {
    const root = rendered();
    tagUiLabels(root, "en-GB");

    const labels = [...root.querySelectorAll(".sr-only, .cx-fmt-label")];
    expect(labels.map((element) => element.textContent?.trim())).toEqual([
      "Added:",
      "Removed:",
      "Text left out",
      expect.stringContaining("Format changes:"),
    ]);
    for (const element of labels) {
      expect(element.getAttribute("lang")).toBe("en-GB");
    }
  });

  it("leaves the official text in the root's Spanish", () => {
    const root = rendered();
    tagUiLabels(root, "en-GB");

    expect(root.getAttribute("lang")).toBe("es");
    const tagged = [...root.querySelectorAll("[lang]")];
    for (const element of tagged) {
      if (element === root) continue;
      expect(element.matches(".sr-only, .cx-fmt-label")).toBe(true);
    }
    for (const selector of ["ins", "del", ".cx-fmt", "[data-block-id]"]) {
      expect(root.querySelector(selector)?.hasAttribute("lang")).toBe(false);
    }
  });
});
