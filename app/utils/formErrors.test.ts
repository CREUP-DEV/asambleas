import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  firstFormErrorId,
  focusFirstFormError,
  focusFirstInvalidField,
} from "./formErrors";

/** Every .vue file under `dir`, recursively. */
function vueFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return vueFiles(path);
    return entry.name.endsWith(".vue") ? [path] : [];
  });
}

describe("form errors (ACC-8)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("picks the first error that names a field", () => {
    expect(firstFormErrorId([])).toBeNull();
    expect(firstFormErrorId([{ id: undefined }, { id: "kind" }])).toBe("kind");
    expect(firstFormErrorId([{ id: "title" }, { id: "kind" }])).toBe("title");
  });

  it("brings that field into view and focuses it", async () => {
    const field = { scrollIntoView: vi.fn(), focus: vi.fn() };
    vi.stubGlobal("document", {
      getElementById: (id: string) => (id === "kind" ? field : null),
    });
    await focusFirstFormError({ errors: [{}, { id: "kind" }] });
    expect(field.scrollIntoView).toHaveBeenCalledWith(
      expect.objectContaining({ block: "center" }),
    );
    expect(field.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("focuses the first invalid control of a form without UForm", async () => {
    const radio = { scrollIntoView: vi.fn(), focus: vi.fn() };
    const group = {
      matches: () => false,
      querySelector: () => radio,
    };
    const root = {
      querySelector: (selector: string) =>
        selector === '[aria-invalid="true"]' ? group : null,
    };
    await focusFirstInvalidField(root as unknown as ParentNode);
    expect(radio.focus).toHaveBeenCalledWith({ preventScroll: true });
    await expect(focusFirstInvalidField(null)).resolves.toBeUndefined();
  });

  it("is hooked to every UForm that validates", () => {
    // A UForm with a schema or a validate function can fail: it must take
    // the reader to the first field in error (`@error`), as
    // focusFirstFormError does (MetadataForm calls it from its own onError).
    const root = join(process.cwd(), "app");
    const unhooked: string[] = [];
    let validating = 0;
    for (const path of vueFiles(root)) {
      const source = readFileSync(path, "utf8");
      for (const match of source.matchAll(/<UForm\b[^>]*>/g)) {
        const tag = match[0];
        if (!/(^|\s):(schema|validate)=/.test(tag)) continue;
        validating += 1;
        if (!/\s@error="/.test(tag)) unhooked.push(path);
      }
    }
    expect(validating).toBeGreaterThan(0);
    expect(unhooked).toEqual([]);
  });

  it("is called by the forms that check their own fields, without UForm", () => {
    // Each validates on saving (or hears a refusal from the server) and
    // must take the reader to the first field in error.
    const forms = [
      "components/agenda/BulkDocumentsModal.vue",
      "components/amendment/AuthorsChange.vue",
      "components/seating/GroupModal.vue",
      "components/seating/PersonModal.vue",
    ];
    const root = join(process.cwd(), "app");
    const missing = forms.filter(
      (path) =>
        !readFileSync(join(root, path), "utf8").includes(
          "focusFirstInvalidField(",
        ),
    );
    expect(missing).toEqual([]);
  });
});
