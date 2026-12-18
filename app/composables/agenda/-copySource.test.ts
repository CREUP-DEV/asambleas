import { describe, expect, it, vi } from "vitest";
import type { AssemblyListDto, AssemblySummaryDto } from "~~/shared/types/api";
import {
  COPY_SOURCE_MAX_PAGES,
  loadCopySources,
  proposedCopySource,
} from "./-copySource";

function entry(
  id: string,
  type: AssemblySummaryDto["type"],
  startDate: string,
): AssemblySummaryDto {
  return { id, type, startDate } as AssemblySummaryDto;
}

const LIST = [
  entry("ago-79", "AGO", "2025-11-14T09:00:00.000Z"),
  entry("ago-80", "AGO", "2026-11-13T09:00:00.000Z"),
  entry("age-12", "AGE", "2026-06-01T09:00:00.000Z"),
  entry("ago-78", "AGO", "2024-11-15T09:00:00.000Z"),
];

describe("proposedCopySource", () => {
  it("proposes the latest earlier assembly of the same type", () => {
    expect(
      proposedCopySource(LIST, {
        id: "ago-81",
        type: "AGO",
        startDate: "2027-11-12T09:00:00.000Z",
      }),
    ).toBe("ago-80");
    expect(
      proposedCopySource(LIST, {
        id: "ago-80",
        type: "AGO",
        startDate: "2026-11-13T09:00:00.000Z",
      }),
    ).toBe("ago-79");
  });

  it("takes the latest of the type when none is earlier, or no date is set", () => {
    expect(
      proposedCopySource(LIST, {
        id: null,
        type: "AGO",
        startDate: "2020-01-01T09:00:00.000Z",
      }),
    ).toBe("ago-80");
    // The creation dialog before the dates are filled in.
    expect(
      proposedCopySource(LIST, { id: null, type: "AGO", startDate: null }),
    ).toBe("ago-80");
  });

  it("proposes none without an assembly of the same type", () => {
    expect(
      proposedCopySource(LIST, {
        id: null,
        type: "AGET",
        startDate: "2027-01-01T09:00:00.000Z",
      }),
    ).toBeUndefined();
    expect(
      proposedCopySource([entry("age-12", "AGE", "2026-06-01T09:00:00.000Z")], {
        id: "age-12",
        type: "AGE",
        startDate: "2026-06-01T09:00:00.000Z",
      }),
    ).toBeUndefined();
  });
});

describe("loadCopySources", () => {
  function page(items: AssemblySummaryDto[], total: number): AssemblyListDto {
    return { items, total, page: 1, pageSize: 2 } as AssemblyListDto;
  }

  it("reads page after page until the list ends", async () => {
    const getPage = vi.fn(async (n: number) =>
      n === 1 ? page(LIST.slice(0, 2), 3) : page(LIST.slice(2, 3), 3),
    );
    expect(await loadCopySources(getPage)).toEqual(LIST.slice(0, 3));
    expect(getPage).toHaveBeenCalledTimes(2);
  });

  it("stops at the page cap", async () => {
    const getPage = vi.fn(async () => page(LIST.slice(0, 2), 1000));
    await loadCopySources(getPage);
    expect(getPage).toHaveBeenCalledTimes(COPY_SOURCE_MAX_PAGES);
  });
});
