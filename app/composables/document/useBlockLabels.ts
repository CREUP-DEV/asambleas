import type { Block } from "~~/shared/types/content";
import {
  type BlockLabel,
  type BlockLabelWords,
  blockLabelPlace,
  blockLabels,
  blockLabelsByKind,
  blockLabelText,
} from "~~/shared/utils/content/locations";
import { useCurrentAssembly } from "../assembly/useCurrentAssembly";

/**
 * Where a block sits, as the screens of an amendment say it («3. Devolución
 * · párrafo 2», «Artículo 15 · apartado k)», «Presupuesto · tabla · fila
 * 4»): blockLabels by kind in an assembly ending on or after
 * BLOCK_LABELS_BY_KIND_FROM (MOT-10), and «párrafo N» counting every block
 * in earlier ones (the closed 80.ª AGO) or outside an assembly.
 */
export function useBlockLabels() {
  const { t } = useI18n();
  const { assembly } = useCurrentAssembly();
  const byKind = computed(() => blockLabelsByKind(assembly.value?.endDate));
  const words: BlockLabelWords = {
    paragraph: (n) => t("amendment.detail.paragraph", { n }),
    item: (item) => t("amendment.detail.listItem", { item }),
    row: (n, table) =>
      table === undefined
        ? t("amendment.detail.tableRow", { n })
        : t("amendment.detail.tableNRow", { n, table }),
  };
  return {
    /** Whether this assembly labels blocks by kind (blockLabelsByKind). */
    byKind,
    /** The labels of a text's blocks (blockLabels). */
    labelsOf: (blocks: Block[]): Map<string, BlockLabel> =>
      blockLabels(blocks, { byKind: byKind.value }),
    /** A label as one line, heading included; null when nothing places it. */
    text: (label: BlockLabel | null | undefined): string | null =>
      blockLabelText(label, words),
    /** The part under the heading alone; null for none. */
    place: (label: BlockLabel): string | null => blockLabelPlace(label, words),
  };
}
