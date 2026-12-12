import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { firstFormErrorId, focusFirstFormError } from "./formErrors";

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

  it("is hooked to the forms the report named", () => {
    const root = join(process.cwd(), "app");
    for (const path of [
      "components/agenda/NewDocumentModal.vue",
      "components/tracking/ExpectedDocumentModal.vue",
      "components/agenda/ItemFormModal.vue",
      "components/assembly/AssemblyCreateModal.vue",
      "components/review/CorrectionModal.vue",
      "pages/asambleas/[assembly]/ajustes.vue",
      "pages/admin/miembros.vue",
    ]) {
      expect(readFileSync(join(root, path), "utf8"), path).toContain(
        '@error="focusFirstFormError"',
      );
    }
  });
});
