import { describe, expect, it } from "vitest";
import { detailEntryWrite, ownsDetailEntry } from "./-detailEntry";

const path = "/asambleas/a/documentos/d";

describe("ownsDetailEntry", () => {
  it("knows the entry the page marked", () => {
    expect(ownsDetailEntry({ amendmentDetail: path, position: 3 }, path)).toBe(
      true,
    );
  });

  it("refuses another page's mark or none", () => {
    expect(
      ownsDetailEntry({ amendmentDetail: "/asambleas/a/documentos/e" }, path),
    ).toBe(false);
    expect(ownsDetailEntry(null, path)).toBe(false);
    expect(ownsDetailEntry("amendmentDetail", path)).toBe(false);
    expect(ownsDetailEntry({}, path)).toBe(false);
    expect(ownsDetailEntry({ amendmentDetail: true }, path)).toBe(false);
  });
});

describe("detailEntryWrite", () => {
  const closed = {
    id: null,
    previous: null,
    current: null,
    owned: false,
    narrow: true,
  };

  it("pushes as a narrow screen opens the detail from the page", () => {
    expect(detailEntryWrite({ ...closed, id: "a" })).toBe("push");
  });

  it("replaces as a wide screen opens it", () => {
    expect(detailEntryWrite({ ...closed, id: "a", narrow: false })).toBe(
      "replace",
    );
  });

  it("replaces a step inside the entry, marked or not", () => {
    const step = { ...closed, id: "b", previous: "a", current: "a" };
    expect(detailEntryWrite(step)).toBe("replace");
    expect(detailEntryWrite({ ...step, owned: true })).toBe("replace");
  });

  it("replaces as it opens in an entry already marked", () => {
    expect(detailEntryWrite({ ...closed, id: "a", owned: true })).toBe(
      "replace",
    );
  });

  it("does nothing when the address already says it", () => {
    // Arrival with a link to the amendment.
    expect(detailEntryWrite({ ...closed, id: "a", current: "a" })).toBe("none");
  });

  it("goes back out of a marked entry as it closes", () => {
    expect(
      detailEntryWrite({ ...closed, previous: "a", current: "a", owned: true }),
    ).toBe("back");
  });

  it("replaces as one opened from a link closes", () => {
    expect(detailEntryWrite({ ...closed, previous: "a", current: "a" })).toBe(
      "replace",
    );
  });

  it("does nothing as Back closes it", () => {
    expect(detailEntryWrite({ ...closed, previous: "a" })).toBe("none");
  });
});
