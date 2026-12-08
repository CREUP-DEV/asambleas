import { describe, expect, it } from "vitest";
import { installPlainTocText } from "./pdfToc";
import { installPdfLayoutPatches } from "./pdfmake";

/** The copy the render process gets (pdfRender.ts embeds it as source). */
const scriptCopy = new Function(
  `const installPlainTocText = ${installPlainTocText.toString()};\n` +
    "return installPlainTocText;",
)() as typeof installPlainTocText;

/** A stand-in for pdfmake's DocMeasure: what measureToc reads of each item. */
function fakeMeasure() {
  const seen: unknown[] = [];
  class Measure {
    measureToc(node: {
      toc: { _items: { _textNodeRef: { text: unknown } }[] };
    }) {
      seen.push(...node.toc._items.map((item) => item._textNodeRef.text));
      return node;
    }
  }
  return { Measure, seen };
}

describe("installPlainTocText", () => {
  it.each([
    ["here", installPlainTocText],
    ["in the render process", scriptCopy],
  ])("gives an index line its heading's plain text (%s)", (_, install) => {
    const { Measure, seen } = fakeMeasure();
    expect(install(Measure)).toBe(true);
    // Idempotent.
    expect(install(Measure)).toBe(true);
    const styled = [{ text: "Becas", color: "#ffffff", link: "https://x" }];
    const plain = { text: styled, tocText: "Becas" };
    const untouched = { text: "Ayudas" };
    // A formula's superscript stays raised: tocText as inlines.
    const raised = [{ text: "E = mc" }, { text: "2", sup: true }];
    const formula = { text: styled, tocText: raised };
    const node = {
      toc: {
        _items: [
          { _textNodeRef: plain },
          { _textNodeRef: untouched },
          { _textNodeRef: formula },
        ],
      },
    };
    new Measure().measureToc(node);
    expect(seen).toEqual(["Becas", "Ayudas", raised]);
    // The heading itself keeps its inlines.
    expect(node.toc._items[0]!._textNodeRef).toBe(plain);
    expect(plain.text).toBe(styled);
  });

  it("refuses what is not pdfmake's measurer", () => {
    expect(installPlainTocText(null)).toBe(false);
    expect(installPlainTocText(() => undefined)).toBe(false);
    expect(scriptCopy({})).toBe(false);
  });

  it("finds pdfmake's measurer and writer", () => {
    expect(installPdfLayoutPatches()).toBe(true);
  });
});
