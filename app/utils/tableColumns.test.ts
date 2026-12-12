import { describe, expect, it } from "vitest";
import { shownFromWidth } from "./tableColumns";

describe("shownFromWidth", () => {
  it("hides the header and the cells below the breakpoint", () => {
    expect(shownFromWidth("lg")).toEqual({
      class: { th: "hidden lg:table-cell", td: "hidden lg:table-cell" },
    });
    expect(shownFromWidth("2xl").class.td).toBe("hidden 2xl:table-cell");
    expect(shownFromWidth("sm").class.th).toBe("hidden sm:table-cell");
  });
});
