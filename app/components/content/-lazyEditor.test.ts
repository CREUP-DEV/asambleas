import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The editor (tiptap, ProseMirror and Nuxt UI's UEditor, some 170 KB gz)
 * loads only for whoever opens one (NAV-4): a reader of a document, of its
 * consolidated text or of the console never downloads it. Its hosts are
 * lazy (`LazyAmendmentComposer`, `LazyTransactionalComposer`), or render
 * `LazyContentBlockEditor` where they stay mounted for everyone (the form
 * corrections, the session's wording dialog and transactional composer).
 * The composers and the draft editor of the edit page render it as is:
 * they load only to edit. And only the editor's own modules import tiptap
 * or `app/utils/editor` (an `import type` loads nothing).
 */
const appDir = fileURLToPath(new URL("../..", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(vue|ts)$/.test(entry.name) && !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });
}

const files = sourceFiles(appDir).map((path) => ({
  name: relative(appDir, path).replaceAll("\\", "/"),
  source: readFileSync(path, "utf8"),
}));

/** The files that render `tag` itself (not its Lazy form). */
function rendering(tag: string): string[] {
  const pattern = new RegExp(`<${tag}(?=[\\s/>])`);
  return files
    .filter(({ source }) => pattern.test(source))
    .map(({ name }) => name)
    .sort();
}

describe("the editor loads only to edit", () => {
  it("finds the app's code", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("is rendered as is only by hosts that load to edit", () => {
    expect(rendering("ContentBlockEditor")).toEqual([
      "components/amendment/Composer.vue",
      "components/document/DraftEditor.vue",
      "components/transactional/Composer.vue",
    ]);
  });

  it("keeps Nuxt UI's editor (auto-imported, no import line) in it", () => {
    for (const tag of ["UEditor", "UEditorToolbar"]) {
      expect(rendering(tag)).toEqual([
        "components/content/BlockEditor.client.vue",
      ]);
    }
  });

  it("has those hosts rendered lazily, or on the edit page only", () => {
    expect(rendering("AmendmentComposer")).toEqual([]);
    expect(rendering("TransactionalComposer")).toEqual([]);
    expect(rendering("DocumentDraftEditor")).toEqual([
      "pages/asambleas/[assembly]/documentos/[document]/editar.vue",
    ]);
  });

  it("is the only code that imports tiptap or app/utils/editor", () => {
    const editorOwn = (name: string) =>
      name === "components/content/BlockEditor.client.vue" ||
      name === "components/content/-tableSelection.ts" ||
      name.startsWith("utils/editor/");
    const importing = files
      .filter(({ name }) => !editorOwn(name))
      .filter(({ source }) =>
        /^\s*import\s+(?!type\b)[^;]*?from\s+["'](@tiptap\/|~\/utils\/editor\/|[^"']*BlockEditor\.client\.vue|[^"']*components\/(amendment|transactional)\/Composer\.vue)/ms.test(
          source,
        ),
      )
      .map(({ name }) => name);
    expect(importing).toEqual([]);
  });

  it("answers a chunk that fails to load", () => {
    // The new-version check runs at once, and the document page closes a
    // composer whose chunk failed instead of leaving an empty workspace.
    const source = (name: string) =>
      files.find((file) => file.name === name)?.source ?? "";
    expect(source("plugins/new-version.client.ts")).toMatch(
      /hook\("app:chunkError",[^]*?checkForNewVersion\(nuxtApp\)/,
    );
    expect(
      source("pages/asambleas/[assembly]/documentos/[document]/index.vue"),
    ).toMatch(/onErrorCaptured\([^]*?__asyncLoader[^]*?vnode\.key/);
  });

  it("Directo's ways to the document page prefetch only when touched", () => {
    // Shown on every phone of the room at once (NAV-4): prefetching them
    // as they show downloaded the document page's chunks on all of them.
    const source = (name: string) =>
      files.find((file) => file.name === name)?.source ?? "";
    expect(source("components/live-view/Debate.vue")).toMatch(
      /:to="amendmentLink"\s+prefetch-on="interaction"/,
    );
    expect(source("components/live-view/DocumentWindow.vue")).toMatch(
      /:to="path"\s+prefetch-on="interaction"/,
    );
  });
});
