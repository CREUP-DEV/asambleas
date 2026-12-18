import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Structural checks for accessibility wiring that lives in templates and
// pages, where a mount would need the whole app (2026-12-12).
const app = join(process.cwd(), "app");
const read = (path: string) => readFileSync(join(app, path), "utf8");

/** Every .vue and .ts source under `dir`, tests left out. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(vue|ts)$/.test(entry.name) && !entry.name.includes(".test.")
      ? [path]
      : [];
  });
}

/**
 * The template tag that holds `index`: from its `<` to the `>` that closes
 * it, outside the attributes' double quotes (where `=>` may sit).
 */
function tagAround(source: string, index: number): string {
  const start = source.lastIndexOf("<", index);
  let quoted = false;
  for (let at = start; at < source.length; at += 1) {
    const char = source[at];
    if (char === '"') quoted = !quoted;
    else if (char === ">" && !quoted) return source.slice(start, at + 1);
  }
  return source.slice(start);
}

describe("accessibility wiring", () => {
  it("the compact «Pasar a PDF» keeps the focus and says why it waits (E-108)", () => {
    const source = read("components/document/FormatSwitch.vue");
    expect(source).toContain(":aria-disabled=\"waits ? 'true' : undefined\"");
    expect(source).toContain(
      ':aria-describedby="waits ? saveFirstId : undefined"',
    );
    expect(source).toContain('@click="openConfirm"');
  });

  it("the documents page says how many are left while filtering (ACC-9)", () => {
    const source = read("pages/asambleas/[assembly]/documentos/index.vue");
    expect(source).toContain('"documents.filteredCount"');
    // The line seen follows the list at once; only what is read out waits.
    expect(source).toMatch(
      /<p class="[^"]*" aria-hidden="true">\s*\{\{ countLine \}\}/,
    );
    expect(source).toMatch(
      /<span class="sr-only" role="status">\s*\{\{ filtering \? countLineShown : countLine \}\}/,
    );
    expect(source).toContain("refDebounced(countLine");
  });

  it("the live view announces outcomes, the Mesa's notice and the recess (ACC-ENM-10, ACC-6)", () => {
    const source = read("pages/asambleas/[assembly]/directo.vue");
    expect(source).toContain("liveDebatedOutcome(");
    expect(source).toContain('"liveView.announce.outcome"');
    expect(source).toContain('"liveView.announce.message"');
    expect(source).toContain("watch(recessLine");
  });

  it("the gutter is a toolbar and a fragment's code is its button (E-050, ACC-ENM-13, ACC-ENM-14)", () => {
    const source = read("components/content/ContentView.vue");
    expect(source).toContain(
      ":role=\"markerButtonsShown ? 'toolbar' : undefined\"",
    );
    expect(source).toContain("common.content.markersLabel");
    expect(source).toContain('"common.content.fromAmendment"');
    expect(source).toContain("onGutterKeydown($event)");
    expect(source).toContain("if (decorateReference(element, id)) return;");
  });

  it("links and buttons that open a new tab say so (DRV-11)", () => {
    // Each says it in its name (a `…NewTab` key, `document.file.opensNewTab`,
    // or a label that is the notice itself, `openPdfTab`) or, where the name
    // feeds other names, in its description (`newTabHintId`).
    const notice = /[Nn]ewTab|openPdfTab/;
    const silent: string[] = [];
    for (const path of sourceFiles(app)) {
      const source = readFileSync(path, "utf8");
      // In a template: the whole tag around `target="_blank"`.
      for (const match of source.matchAll(/target="_blank"/g)) {
        const tag = tagAround(source, match.index);
        if (!notice.test(tag)) silent.push(`${path}: ${tag.slice(0, 80)}`);
      }
      // A menu item or a link built in script: its object literal, up to
      // the line that closes it.
      for (const match of source.matchAll(/target: "_blank"/g)) {
        const end = source.slice(match.index).search(/\n\s*\},?\s*\n/);
        const item = source.slice(
          source.lastIndexOf("{", match.index),
          end < 0 ? undefined : match.index + end,
        );
        if (!notice.test(item)) silent.push(`${path}: ${item.slice(0, 80)}`);
      }
    }
    expect(silent).toEqual([]);
    // The links inside a PDF, built one by one.
    expect(read("components/document/PdfPages.client.vue")).toContain(
      '`${href} ${t("document.file.opensNewTab")}`',
    );
  });

  it("the hub's stale button is named by its visible text first (ACC-6)", () => {
    expect(read("pages/asambleas/[assembly].vue")).toContain(
      "`${t('assembly.hub.stale')}. ${t('assembly.hub.staleDescription')}`",
    );
  });
});
