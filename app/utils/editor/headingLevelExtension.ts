import { Extension } from "@tiptap/core";

/**
 * Writes a heading's block level as `data-cx-level`, as the views do
 * (render.ts): main.css styles headings by it once for the editor and the
 * views alike, whatever their tag (ARQ-34). The editor's h1-h4 are block
 * levels 1-4, the views' h2-h5 or `p.cx-heading`. Nothing is stored: the
 * attribute only renders the node's own `level`, and is never read from
 * pasted HTML.
 */
export const HeadingLevelExtension = Extension.create({
  name: "headingLevel",
  addGlobalAttributes() {
    return [
      {
        types: ["heading"],
        attributes: {
          cxLevel: {
            default: null,
            keepOnSplit: false,
            parseHTML: () => null,
            renderHTML: (attributes) =>
              typeof attributes.level === "number"
                ? { "data-cx-level": String(attributes.level) }
                : {},
          },
        },
      },
    ];
  },
});
