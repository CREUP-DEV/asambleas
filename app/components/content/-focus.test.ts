import { describe, expect, it } from "vitest";
import { applyAmendmentFocus, focusSelector } from "./-focus";

/** An element with a class list (enough for applyAmendmentFocus). */
function fakeElement(classes: string[] = []) {
  const set = new Set(classes);
  return {
    set,
    classList: {
      add: (name: string) => set.add(name),
      remove: (name: string) => set.delete(name),
    },
  };
}

/** A root answering each selector with the elements given for it. */
function fakeRoot(answers: Record<string, ReturnType<typeof fakeElement>[]>) {
  const asked: string[] = [];
  const root = {
    asked,
    querySelectorAll: (selector: string) => {
      asked.push(selector);
      return answers[selector] ?? [];
    },
  };
  return root as typeof root & ParentNode;
}

describe("focusSelector (MES-5)", () => {
  it("picks an amendment's fragments, never a whole block nor its code", () => {
    expect(focusSelector("a1")).toBe(
      '[data-amendment-id="a1"]:not([data-block-id]):not(.cx-ref)',
    );
  });

  it("escapes quotes and backslashes in the id", () => {
    expect(focusSelector('a"b\\c')).toBe(
      '[data-amendment-id="a\\"b\\\\c"]:not([data-block-id]):not(.cx-ref)',
    );
  });
});

describe("applyAmendmentFocus (MES-5)", () => {
  it("moves the ring from the old amendment's fragments to the new one's", () => {
    const old = fakeElement(["cx-prov", "cx-focus"]);
    const fresh = [fakeElement(["cx-prov"]), fakeElement(["cx-ins"])];
    const root = fakeRoot({
      ".cx-focus": [old],
      [focusSelector("b")]: fresh,
    });
    applyAmendmentFocus(root, "b");
    expect(old.set.has("cx-focus")).toBe(false);
    expect(old.set.has("cx-prov")).toBe(true);
    for (const element of fresh) expect(element.set.has("cx-focus")).toBe(true);
  });

  it("only clears the ring without a focus", () => {
    const old = fakeElement(["cx-focus"]);
    const root = fakeRoot({ ".cx-focus": [old] });
    applyAmendmentFocus(root, null);
    expect(old.set.has("cx-focus")).toBe(false);
    expect(root.asked).toEqual([".cx-focus"]);
  });
});
