import { describe, expect, it } from "vitest";
import { createApp, ref } from "vue";
import { FOLD_OPEN, RAIL_EXPANDED, useSectionShown } from "./-sectionShown";

/** useSectionShown under what an app provides. */
function shownWith(provided: {
  open?: ReturnType<typeof ref<boolean>>;
  expanded?: ReturnType<typeof ref<boolean>>;
}) {
  const app = createApp({});
  if (provided.open)
    app.provide(FOLD_OPEN, provided.open as { value: boolean });
  if (provided.expanded) {
    app.provide(RAIL_EXPANDED, provided.expanded as { value: boolean });
  }
  return app.runWithContext(() => useSectionShown());
}

describe("useSectionShown (MES-5)", () => {
  it("shows outside a fold and a side column", () => {
    expect(shownWith({}).value).toBe(true);
  });

  it("follows the fold and the side column, both open to show", () => {
    const open = ref(false);
    const expanded = ref(true);
    const shown = shownWith({ open, expanded });
    expect(shown.value).toBe(false);
    open.value = true;
    expect(shown.value).toBe(true);
    expanded.value = false;
    expect(shown.value).toBe(false);
  });

  it("follows a fold alone, on a phone", () => {
    const open = ref(true);
    const shown = shownWith({ open });
    expect(shown.value).toBe(true);
    open.value = false;
    expect(shown.value).toBe(false);
  });
});
