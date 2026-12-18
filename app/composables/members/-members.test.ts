import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MEMBERS_KEYS,
  MEMBERS_QUERIES,
  MEMBERS_URL,
  MEMBERS_VARIANTS,
  membersKey,
  readMembers,
} from "./-members";

function fakeApi() {
  const get = vi.fn(async (..._args: unknown[]) => [] as unknown[]);
  return { api: { get } as never, get };
}

describe("the lists of members (ARQ-23)", () => {
  it("asks GET /api/members the same queries as before", () => {
    expect(MEMBERS_URL).toBe("/api/members");
    expect(MEMBERS_QUERIES).toEqual({
      active: undefined,
      all: { all: 1 },
      amendmentAuthors: { for: "amendment" },
      admin: { all: 1, guests: 1 },
    });
  });

  it("gives each list one key, the same on every call", () => {
    expect(MEMBERS_VARIANTS).toEqual([
      "active",
      "all",
      "amendmentAuthors",
      "admin",
    ]);
    expect(MEMBERS_VARIANTS.map(membersKey)).toEqual([
      "members:active",
      "members:all",
      "members:amendmentAuthors",
      "members:admin",
    ]);
    for (const variant of MEMBERS_VARIANTS) {
      expect(membersKey(variant)).toBe(membersKey(variant));
    }
    expect(MEMBERS_KEYS).toEqual(MEMBERS_VARIANTS.map(membersKey));
  });

  it("gives each query shape its own key, and one shape one key", () => {
    const shapes = MEMBERS_VARIANTS.map((variant) =>
      JSON.stringify(MEMBERS_QUERIES[variant] ?? null),
    );
    expect(new Set(shapes).size).toBe(shapes.length);
    expect(new Set(MEMBERS_KEYS).size).toBe(MEMBERS_KEYS.length);
  });

  it("reads a list with its query and the caller's signal", async () => {
    const { api, get } = fakeApi();
    const signal = new AbortController().signal;
    await readMembers(api);
    await readMembers(api, "all", { signal });
    expect(get.mock.calls).toEqual([
      ["/api/members", undefined, undefined],
      ["/api/members", { all: 1 }, { signal }],
    ]);
  });
});

/** A stand-in for Nuxt's useAsyncData: one shared entry per key. */
function stubNuxt() {
  const entries = new Map<
    string,
    {
      handler: (app: unknown, ctx: { signal: AbortSignal }) => Promise<unknown>;
      options: Record<string, unknown>;
      data: { value: unknown };
      status: { value: string };
      error: { value: unknown };
      runs: Array<Record<string, unknown> | undefined>;
    }
  >();
  const state = new Map<string, { value: unknown }>();
  const get = vi.fn(async (..._args: unknown[]) => [{ id: "m1" }]);
  vi.stubGlobal("useApi", () => ({ get }));
  vi.stubGlobal("useState", (key: string, init: () => unknown) => {
    if (!state.has(key)) state.set(key, { value: init() });
    return state.get(key);
  });
  vi.stubGlobal(
    "useAsyncData",
    (
      key: string,
      handler: (app: unknown, ctx: { signal: AbortSignal }) => Promise<unknown>,
      options: Record<string, unknown>,
    ) => {
      if (!entries.has(key)) {
        entries.set(key, {
          handler,
          options,
          data: { value: (options.default as () => unknown)() },
          status: { value: "idle" },
          error: { value: undefined },
          runs: [],
        });
      }
      const entry = entries.get(key)!;
      const execute = async (opts?: Record<string, unknown>) => {
        entry.runs.push(opts);
        entry.status.value = "pending";
        entry.data.value = await entry.handler(null, {
          signal: new AbortController().signal,
        });
        entry.status.value = "success";
      };
      return {
        data: entry.data,
        status: entry.status,
        error: entry.error,
        execute,
        refresh: execute,
      };
    },
  );
  const refreshNuxtData = vi.fn(async () => {});
  vi.stubGlobal("refreshNuxtData", refreshNuxtData);
  return { entries, get, refreshNuxtData };
}

describe("useMembers (ARQ-23)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads each list once under its shared key, for every reader", async () => {
    const { entries, get } = stubNuxt();
    const { useMembers } = await import("./useMembers");
    await useMembers("all");
    await useMembers("all");
    const later = useMembers("all", { immediate: false });
    await later.load();
    expect([...entries.keys()]).toEqual(["members:all"]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]?.slice(0, 2)).toEqual([
      "/api/members",
      { all: 1 },
    ]);
    expect(entries.get("members:all")!.options).toMatchObject({
      server: false,
      lazy: true,
      immediate: false,
    });
    expect(entries.get("members:all")!.runs).toEqual([{ dedupe: "defer" }]);
    expect(later.data.value).toEqual([{ id: "m1" }]);
  });

  it("waits for load() when it is not immediate, and refreshes with cancel", async () => {
    const { entries, get } = stubNuxt();
    const { useMembers } = await import("./useMembers");
    const list = useMembers("active", { immediate: false });
    expect(get).not.toHaveBeenCalled();
    expect(list.data.value).toEqual([]);
    await list.refresh();
    expect(entries.get("members:active")!.runs).toEqual([{ dedupe: "cancel" }]);
    expect(get.mock.calls[0]?.[1]).toBeUndefined();
  });

  it("starts a new entry with the last good list, not an empty one", async () => {
    const { entries } = stubNuxt();
    const { useMembers } = await import("./useMembers");
    await useMembers("admin");
    entries.delete("members:admin");
    const next = useMembers("admin", { immediate: false });
    expect(next.data.value).toEqual([{ id: "m1" }]);
    expect(next.status.value).toBe("idle");
  });

  it("refreshes every list after a change to the members", async () => {
    const { refreshNuxtData } = stubNuxt();
    const { refreshMembers } = await import("./useMembers");
    await refreshMembers();
    expect(refreshNuxtData).toHaveBeenCalledWith([
      "members:active",
      "members:all",
      "members:amendmentAuthors",
      "members:admin",
    ]);
  });
});
