import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

// A scripted update: what it set, its WHERE, and the rows it returns.
const state = vi.hoisted(() => ({
  updates: [] as { set: Record<string, unknown>; where: unknown }[],
  returned: [{ id: "u1" }] as { id: string }[],
}));

vi.mock("../../db", () => ({
  db: {
    update: () => ({
      set: (set: Record<string, unknown>) => ({
        where: (where: unknown) => ({
          returning: async () => {
            state.updates.push({ set, where });
            return state.returned;
          },
        }),
      }),
    }),
  },
}));

const { storeAccountLocale } = await import("./accountLocale");
type Actor = Parameters<typeof storeAccountLocale>[0];

const actor = (impersonating: boolean): Actor =>
  ({
    user: { id: "u1" },
    impersonation: impersonating ? { id: "i1" } : null,
  }) as unknown as Actor;

const whereSql = (where: unknown) =>
  new PgDialect().sqlToQuery(where as SQL).sql;

beforeEach(() => {
  state.updates = [];
  state.returned = [{ id: "u1" }];
});

describe("storeAccountLocale", () => {
  it("never writes while an Admin acts as the account", async () => {
    expect(await storeAccountLocale(actor(true), "en")).toBe(false);
    expect(state.updates).toEqual([]);
  });

  it("stores the language without moving the row's lock", async () => {
    expect(await storeAccountLocale(actor(false), "gl")).toBe(true);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]!.set.locale).toBe("gl");
    expect(state.updates[0]!.set.updatedAt).toBeDefined();
    expect(whereSql(state.updates[0]!.where)).not.toContain("is null");
  });

  it("with onlyIfUnset, writes only an account with no language", async () => {
    state.returned = [];
    expect(
      await storeAccountLocale(actor(false), "en", { onlyIfUnset: true }),
    ).toBe(false);
    expect(whereSql(state.updates[0]!.where)).toContain(
      '"users"."locale" is null',
    );
  });
});
