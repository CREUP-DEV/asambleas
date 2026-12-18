import { describe, expect, it } from "vitest";
import { HEADCOUNTS_FOR_LIVE } from "../../constants/headcount";
import { headcountsQuerySchema } from "./headcount";

describe("headcountsQuerySchema", () => {
  it("reads the live view's shape and nothing else", () => {
    expect(headcountsQuerySchema.parse({})).toEqual({});
    expect(headcountsQuerySchema.parse({ for: HEADCOUNTS_FOR_LIVE })).toEqual({
      for: HEADCOUNTS_FOR_LIVE,
    });
    expect(headcountsQuerySchema.safeParse({ for: "mesa" }).success).toBe(
      false,
    );
  });

  it("lets the room view's parameter through", () => {
    expect(headcountsQuerySchema.parse({ view: "room" })).toEqual({});
  });
});
