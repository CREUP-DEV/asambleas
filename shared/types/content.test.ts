import { describe, expect, it } from "vitest";
import {
  HEADING_MAX_LEVEL,
  LIST_MAX_LEVEL,
  clampHeadingLevel,
  clampListLevel,
} from "./content";
import { blockSchema } from "../utils/schemas/content";

describe("block levels (ARQ-14)", () => {
  it("a list item's level stays within 0..LIST_MAX_LEVEL, none being 0", () => {
    expect(clampListLevel(undefined)).toBe(0);
    expect(clampListLevel(-1)).toBe(0);
    expect(clampListLevel(3)).toBe(3);
    expect(clampListLevel(LIST_MAX_LEVEL)).toBe(LIST_MAX_LEVEL);
    expect(clampListLevel(LIST_MAX_LEVEL + 2)).toBe(LIST_MAX_LEVEL);
  });

  it("a heading's level stays within 1..HEADING_MAX_LEVEL, none being 1", () => {
    expect(clampHeadingLevel(undefined)).toBe(1);
    expect(clampHeadingLevel(0)).toBe(1);
    expect(clampHeadingLevel(2)).toBe(2);
    expect(clampHeadingLevel(HEADING_MAX_LEVEL)).toBe(HEADING_MAX_LEVEL);
    expect(clampHeadingLevel(6)).toBe(HEADING_MAX_LEVEL);
  });

  it("the schema stores no level the list clamp would cut", () => {
    const block = (level: number) =>
      blockSchema.safeParse({
        id: "block-1",
        type: "list_item",
        level,
        text: "Uno",
      }).success;
    expect(block(LIST_MAX_LEVEL)).toBe(true);
    expect(block(LIST_MAX_LEVEL + 1)).toBe(false);
  });
});
