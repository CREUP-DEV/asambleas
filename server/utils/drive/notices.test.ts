import { beforeEach, describe, expect, it, vi } from "vitest";

// The query answers these rows; the configuration is switched per test.
const state = vi.hoisted(() => ({
  rows: [] as unknown[],
  selects: 0,
  configured: true,
}));

vi.mock("../../db", () => {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: async () => state.rows,
  };
  return {
    db: {
      select: () => {
        state.selects += 1;
        return chain;
      },
    },
  };
});
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));
vi.mock("../auth/rbac", () => ({
  getEffectivePermissions: vi.fn(),
  isAdmin: (name: string | null | undefined) => name === "Admin",
}));
vi.mock("./config", () => ({
  readDriveConfig: () => (state.configured ? {} : null),
}));
vi.mock("../domain/workRefs", () => ({
  assemblyRef: (row: { id: string }) => ({
    id: row.id,
    slug: `${row.id}-slug`,
    label: row.id,
    number: 80,
    type: "AGO",
  }),
}));

const { testActor } = await import("../../testing/actor");
const { PERMISSION_KEYS } = await import("~~/shared/constants/permissions");
const { DRIVE_FAILING_NOTICE_TYPE } = await import("~~/shared/constants/drive");
const { loadDriveNotices } = await import("./notices");

const manager = () =>
  testActor({ permissions: [PERMISSION_KEYS.ASSEMBLY_MANAGE] });
const now = new Date("2026-12-04T12:00:00Z");

beforeEach(() => {
  state.rows = [];
  state.selects = 0;
  state.configured = true;
});

describe("loadDriveNotices", () => {
  it("tells a manager about a copy failing since an hour ago, new from the hour on", async () => {
    state.rows = [
      {
        assembly: { id: "s1", status: "closed" },
        failingSince: new Date("2026-12-04T10:15:00Z"),
        lastError: "forbidden",
      },
    ];
    expect(await loadDriveNotices(manager(), now)).toEqual([
      {
        id: "drive:s1:2026-12-04T10:15:00.000Z",
        assembly: {
          id: "s1",
          slug: "s1-slug",
          label: "s1",
          number: 80,
          type: "AGO",
        },
        document: null,
        amendment: null,
        ownAmendment: false,
        type: DRIVE_FAILING_NOTICE_TYPE,
        by: null,
        value: "forbidden",
        at: "2026-12-04T10:15:00.000Z",
        visibleAt: "2026-12-04T11:15:00.000Z",
      },
    ]);
  });

  it("asks nothing for an account that does not manage assemblies", async () => {
    expect(await loadDriveNotices(testActor({ memberId: "m1" }), now)).toEqual(
      [],
    );
    expect(state.selects).toBe(0);
  });

  it("asks nothing on a server without the Drive account, whose failures nothing retries", async () => {
    state.configured = false;
    expect(await loadDriveNotices(manager(), now)).toEqual([]);
    expect(state.selects).toBe(0);
  });
});
