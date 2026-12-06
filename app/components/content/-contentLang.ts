import { LOCALE_DEFINITIONS } from "~~/shared/constants/locales";

/**
 * The language of official text: the articles, the amendments' wording, the
 * consolidated text and their PDFs stay Spanish whatever the interface's
 * language, so the view that shows them declares it (WCAG 3.1.2). A screen
 * reader then reads them with a Spanish voice and the browser hyphenates the
 * justified column with the Spanish dictionary.
 */
export const CONTENT_LANG = "es";

/**
 * What render.ts writes into the text in the interface's language: the
 * hidden words of a diff ("Added:", «[…]» said in words) and the note that
 * says what changes of format.
 */
const UI_LABELS = ".sr-only, .cx-fmt-label";

/** The BCP 47 tag of an interface language, as `<html lang>` carries it. */
export function uiLanguageTag(locale: string): string {
  return (
    LOCALE_DEFINITIONS.find((entry) => entry.code === locale)?.language ??
    "es-ES"
  );
}

/**
 * Gives the interface's language back to the words render.ts writes in it
 * inside a Spanish root, so they are not read with a Spanish voice.
 */
export function tagUiLabels(root: ParentNode, uiLang: string): void {
  root.querySelectorAll(UI_LABELS).forEach((element) => {
    element.setAttribute("lang", uiLang);
  });
}
