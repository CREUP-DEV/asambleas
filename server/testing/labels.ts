import { EXPORT_LOCALES, loadExportLabels } from "../utils/export/labels";

/**
 * Every language's labels, for a test that builds a PDF, a Word file or an
 * email itself instead of through the entry point that loads them
 * (loadExportLabels, IDI-1).
 */
export async function loadAllExportLabels(): Promise<void> {
  await Promise.all(EXPORT_LOCALES.map((locale) => loadExportLabels(locale)));
}
