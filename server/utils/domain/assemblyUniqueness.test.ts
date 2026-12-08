import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it, vi } from "vitest";

/**
 * The 409s of an assembly's type and number (ERR-3): the one the route
 * checks first and the unique index a race hits both carry
 * `assembly_number_taken`, which the forms word on the number field; any
 * other unique violation keeps the plain 409.
 */
vi.mock("../../db", () => ({ db: {} }));
vi.mock("../core/logger", () => ({ logError: vi.fn() }));
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));

const { assemblyNumberTaken, throwAssemblyMutationError } =
  await import("./assemblies");
const { ASSEMBLY_NUMBER_TAKEN_REASON } =
  await import("~~/shared/constants/errorReasons");

const violation = (constraint: string) =>
  new DrizzleQueryError(
    'insert into "assemblies" ("number", "type") values ($1, $2)',
    [80, "AGO"],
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

describe("an assembly's type and number taken", () => {
  it("is a 409 with its reason when the route finds it", () => {
    expect(caught(() => assemblyNumberTaken())).toMatchObject({
      statusCode: 409,
      data: { reason: ASSEMBLY_NUMBER_TAKEN_REASON },
    });
  });

  it("is the same when a race hits the unique index", () => {
    expect(
      caught(() =>
        throwAssemblyMutationError(
          "assemblies.create",
          violation("assemblies_type_number_unique"),
          {} as never,
        ),
      ),
    ).toMatchObject({
      statusCode: 409,
      data: { reason: ASSEMBLY_NUMBER_TAKEN_REASON },
    });
  });

  it("leaves another unique index without that reason", () => {
    const error = caught(() =>
      throwAssemblyMutationError(
        "agenda.create",
        violation("assembly_milestones_key_unique"),
        {} as never,
      ),
    );
    expect(error.statusCode).toBe(409);
    expect(
      (error.data as { reason?: unknown } | undefined)?.reason,
    ).toBeUndefined();
  });
});
