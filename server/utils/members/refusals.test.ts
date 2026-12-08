import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it, vi } from "vitest";

vi.mock("../core/logger", () => ({ logError: vi.fn() }));

const { memberAcronymTaken, throwMemberMutationError } =
  await import("./refusals");
const { MEMBER_ACRONYM_TAKEN_REASON } =
  await import("~~/shared/constants/errorReasons");

// Invented acronyms: never a real member's.
const violation = (constraint: string) =>
  new DrizzleQueryError(
    'insert into "members" ("acronym") values ($1)',
    ["XYZQ"],
    Object.assign(new Error("duplicate key value"), {
      code: "23505",
      constraint,
    }),
  );

function caught(run: () => unknown): { statusCode?: number; data?: unknown } {
  try {
    run();
  } catch (error) {
    return error as { statusCode?: number; data?: unknown };
  }
  throw new Error("nothing thrown");
}

describe("a member's acronym taken (ERR-3)", () => {
  const taken = {
    statusCode: 409,
    data: { reason: MEMBER_ACRONYM_TAKEN_REASON },
  };

  it("is a 409 with its reason when the route finds it", () => {
    expect(caught(() => memberAcronymTaken())).toMatchObject(taken);
  });

  it("is the same when a race hits the unique index", () => {
    expect(
      caught(() =>
        throwMemberMutationError(
          "members.create",
          violation("members_acronym_unique"),
          {} as never,
        ),
      ),
    ).toMatchObject(taken);
  });

  it("leaves another unique index, and an HTTP error, as they were", () => {
    const other = caught(() =>
      throwMemberMutationError(
        "members.create",
        violation("members_email_unique"),
        {} as never,
      ),
    );
    expect(other.statusCode).toBe(409);
    expect(
      (other.data as { reason?: unknown } | undefined)?.reason,
    ).toBeUndefined();
    const stale = Object.assign(new Error("stale"), { statusCode: 409 });
    expect(
      caught(() =>
        throwMemberMutationError("members.update", stale, {} as never),
      ),
    ).toBe(stale);
  });
});
