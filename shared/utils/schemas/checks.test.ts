import { describe, expectTypeOf, it } from "vitest";
import type { BodyMatches } from "./checks";

// The checks are types: these assertions are verified by the type check.
describe("BodyMatches", () => {
  it("passes a schema that keeps every key of the type", () => {
    expectTypeOf<
      BodyMatches<{ a: string; b?: number }, { a: string; b?: number; c?: 1 }>
    >().toEqualTypeOf<true>();
  });

  it("names an optional key the schema forgot", () => {
    expectTypeOf<
      BodyMatches<{ a: string; b?: number }, { a: string }>
    >().toEqualTypeOf<{ missingInSchema: "b" }>();
  });

  it("names a key of the type that no branch of a union schema carries", () => {
    type Body =
      | { action: "x"; note?: string }
      | { action: "y"; wholeVote?: boolean };
    type Output = { action: "x"; note?: string } | { action: "y" };
    expectTypeOf<BodyMatches<Body, Output>>().toEqualTypeOf<{
      missingInSchema: "wholeVote";
    }>();
  });

  it("names a key the type gives every branch and the schema only some", () => {
    type Body = ({ action: "x" } | { action: "y" }) & { project?: boolean };
    type Output = { action: "x"; project?: boolean } | { action: "y" };
    expectTypeOf<BodyMatches<Body, Output>>().toEqualTypeOf<{
      missingInSchema: "project";
    }>();
  });
});
