import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Structural checks for accessibility wiring that lives in templates and
// pages, where a mount would need the whole app (2026-12-12).
const app = join(process.cwd(), "app");
const read = (path: string) => readFileSync(join(app, path), "utf8");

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

  it("buttons that open a new tab say so (DRV-11)", () => {
    for (const path of [
      "components/document/PdfPages.client.vue",
      "pages/asambleas/[assembly]/convocatoria/index.vue",
    ]) {
      expect(read(path), path).toContain("document.file.opensNewTab");
    }
  });

  it("the hub's stale button is named by its visible text first (ACC-6)", () => {
    expect(read("pages/asambleas/[assembly].vue")).toContain(
      "`${t('assembly.hub.stale')}. ${t('assembly.hub.staleDescription')}`",
    );
  });
});
