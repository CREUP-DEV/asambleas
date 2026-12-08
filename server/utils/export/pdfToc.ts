/**
 * An index line that reads its heading's plain text. pdfmake builds each
 * line of a `toc` from the `text` of the node marked with `tocItem`, its
 * inlines as they are: the colours and links of a heading's own marks win
 * over the line's `tocStyle` (white on white for a heading on the burgundy
 * bar, a link that turns the line into an external one) and a note that
 * opens the heading («[Pendiente de conciliar …]») goes into the index too.
 * A heading node with `tocText` (content.ts: a string, or inlines when it
 * keeps a formula's subscripts and superscripts; pdfSerial.ts cuts either
 * into the latin-ext font as it cuts `text`) gives its line that text
 * instead, in the line's own style; its destination and page stay the
 * heading's.
 *
 * Runs in the render process too (pdfRender.ts takes its source): it must
 * not reach anything outside itself.
 */

interface TocItemLike {
  _textNodeRef?: { text?: unknown; tocText?: unknown } | null;
}

interface DocMeasureLike {
  measureToc(node: { toc?: { _items?: TocItemLike[] } }): unknown;
}

/**
 * Makes pdfmake's DocMeasure (its class, from `pdfmake/js/DocMeasure`)
 * read `tocText` for an index line. False when the class is not the one
 * expected: the index then reads the heading's inlines as it always did.
 * Idempotent. Since pdfmake 0.3.15 the index's table is built on the first
 * measure only and measured again on a later layout pass: its lines copied
 * the plain text then, so the swap only matters on that first call.
 */
export function installPlainTocText(measure: unknown): boolean {
  const proto =
    typeof measure === "function"
      ? (measure.prototype as Partial<DocMeasureLike> & {
          plainTocText?: boolean;
        })
      : null;
  if (!proto || typeof proto.measureToc !== "function") return false;
  if (proto.plainTocText) return true;
  const stock = proto.measureToc;
  proto.measureToc = function (
    this: DocMeasureLike,
    node: { toc?: { _items?: TocItemLike[] } },
  ) {
    const items = node && node.toc && node.toc._items;
    if (!Array.isArray(items)) return stock.call(this, node);
    const refs = items.map((item) => item._textNodeRef);
    for (const item of items) {
      const ref = item._textNodeRef;
      if (
        ref &&
        (typeof ref.tocText === "string" || Array.isArray(ref.tocText))
      ) {
        item._textNodeRef = { ...ref, text: ref.tocText };
      }
    }
    try {
      return stock.call(this, node);
    } finally {
      items.forEach((item, index) => {
        item._textNodeRef = refs[index];
      });
    }
  };
  proto.plainTocText = true;
  return true;
}
