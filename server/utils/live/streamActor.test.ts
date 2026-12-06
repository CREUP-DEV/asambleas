import { createError } from "h3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logError } from "../core/logger";
import {
  LIVE_ACTOR_CHECK_EVERY_PINGS,
  LIVE_ACTOR_CHECK_LOG_INTERVAL_MS,
  checkLiveActor,
  createLiveActorSchedule,
  isDefiniteAuthFailure,
  liveActorFingerprint,
  type LiveActorCheck,
  type LiveHeartbeatAction,
} from "./streamActor";
import { LIVE_HEARTBEAT_INTERVAL_MS } from "./sse";

vi.mock("../core/logger", () => ({ logError: vi.fn() }));

type FingerprintInput = Parameters<typeof liveActorFingerprint>[0];

function reader(overrides: Partial<FingerprintInput> = {}): FingerprintInput {
  return {
    user: {
      id: "u1",
      name: "Ana",
      email: "ana@example.org",
      image: null,
      roleId: "role-delegate",
      externalRole: null,
      externalName: null,
      externalInitials: null,
      university: null,
      memberId: "m1",
      lastRoleSyncAt: null,
      role: { id: "role-delegate", name: "Delegado" },
    },
    memberId: "m1",
    memberKind: "asociado",
    isAdmin: false,
    permissions: ["amendment:create", "assembly:view"] as never,
    impersonation: null,
    ...overrides,
  };
}

describe("liveActorFingerprint", () => {
  it("ignores the order of the permissions and what does not change reading", () => {
    const base = reader();
    const same = reader({
      user: {
        ...base.user,
        name: "Ana María",
        image: "/api/avatars/x.webp",
        lastRoleSyncAt: new Date(),
      },
      permissions: ["assembly:view", "amendment:create"] as never,
    });
    expect(liveActorFingerprint(same)).toBe(liveActorFingerprint(base));
  });

  it("changes with the role, a permission, the member or an impersonation", () => {
    const base = reader();
    const fingerprint = liveActorFingerprint(base);
    const variants: FingerprintInput[] = [
      reader({
        user: {
          ...base.user,
          roleId: "role-other",
          role: { id: "role-other", name: "Otro" },
        },
      }),
      reader({ permissions: ["assembly:view"] as never }),
      reader({ memberId: null }),
      reader({ memberKind: "sectorial" }),
      reader({ isAdmin: true }),
      reader({ user: { ...base.user, id: "u2" } }),
      reader({
        impersonation: {
          id: "imp1",
          admin: { id: "a1", name: "Admin", email: "admin@example.org" },
          targetUserId: "u1",
          reason: "support",
          startedAt: new Date(0),
          expiresAt: new Date(1),
        },
      }),
    ];
    for (const variant of variants) {
      expect(liveActorFingerprint(variant)).not.toBe(fingerprint);
    }
  });
});

describe("isDefiniteAuthFailure", () => {
  it("is a 401 and nothing else", () => {
    expect(isDefiniteAuthFailure(createError({ statusCode: 401 }))).toBe(true);
    expect(isDefiniteAuthFailure(createError({ statusCode: 500 }))).toBe(false);
    expect(isDefiniteAuthFailure(createError({ statusCode: 403 }))).toBe(false);
    expect(isDefiniteAuthFailure(new Error("connection reset"))).toBe(false);
    expect(isDefiniteAuthFailure(undefined)).toBe(false);
  });
});

describe("checkLiveActor", () => {
  const fingerprint = liveActorFingerprint(reader());

  it("is `same` while the actor reads as when the stream opened", async () => {
    await expect(
      checkLiveActor(fingerprint, async () => reader()),
    ).resolves.toBe("same");
  });

  it("is `changed` when the actor changed or the session no longer stands", async () => {
    await expect(
      checkLiveActor(fingerprint, async () => reader({ memberId: "m2" })),
    ).resolves.toBe("changed");
    await expect(
      checkLiveActor(fingerprint, () =>
        Promise.reject(
          createError({ statusCode: 401, message: "No autorizado" }),
        ),
      ),
    ).resolves.toBe("changed");
  });

  it("is `unknown` when the check fails for another reason", async () => {
    await expect(
      checkLiveActor(fingerprint, () =>
        Promise.reject(new Error("ECONNREFUSED")),
      ),
    ).resolves.toBe("unknown");
    await expect(
      checkLiveActor(fingerprint, () =>
        Promise.reject(createError({ statusCode: 500 })),
      ),
    ).resolves.toBe("unknown");
  });
});

describe("logging a check that fails unexpectedly", () => {
  const fingerprint = liveActorFingerprint(reader());
  let clock = Date.now();

  beforeEach(() => {
    vi.useFakeTimers();
    // Each test starts well past any window an earlier one opened.
    clock += 10 * LIVE_ACTOR_CHECK_LOG_INTERVAL_MS;
    vi.setSystemTime(clock);
    vi.mocked(logError).mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("logs a failure that is not an HTTP error, and still answers `unknown`", async () => {
    const bug = new TypeError("x is not a function");
    await expect(
      checkLiveActor(fingerprint, () => Promise.reject(bug)),
    ).resolves.toBe("unknown");
    expect(logError).toHaveBeenCalledWith("live.actor_check", bug, {
      skipped: 0,
    });
  });

  it("never logs an HTTP error, a 401 or another", async () => {
    await checkLiveActor(fingerprint, () =>
      Promise.reject(createError({ statusCode: 401 })),
    );
    await checkLiveActor(fingerprint, () =>
      Promise.reject(createError({ statusCode: 500 })),
    );
    expect(logError).not.toHaveBeenCalled();
  });

  it("logs once a minute at most, for every stream together", async () => {
    const fail = () =>
      checkLiveActor(fingerprint, () => Promise.reject(new Error("down")));
    for (let stream = 0; stream < 150; stream += 1) await fail();
    expect(logError).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LIVE_ACTOR_CHECK_LOG_INTERVAL_MS);
    await fail();
    expect(logError).toHaveBeenCalledTimes(2);
    expect(logError).toHaveBeenLastCalledWith(
      "live.actor_check",
      expect.any(Error),
      { skipped: 149 },
    );
  });

  it("logs a check that throws", async () => {
    const bug = new Error("bug");
    const schedule = createLiveActorSchedule({
      check: () => Promise.reject(bug),
      every: 1,
    });
    await expect(schedule.beat()).resolves.toBe("quiet");
    expect(logError).toHaveBeenCalledWith("live.actor_check", bug, {
      skipped: 0,
    });
  });
});

describe("createLiveActorSchedule", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /**
   * A heartbeat like live.get.ts's: every LIVE_HEARTBEAT_INTERVAL_MS it
   * pings at once, then beats and marks the viewer seen or closes.
   */
  function stream(options: {
    check: () => Promise<LiveActorCheck>;
    random?: () => number;
  }) {
    const log: string[] = [];
    let closed = false;
    const schedule = createLiveActorSchedule(options);
    const timer = setInterval(() => {
      log.push("ping");
      void schedule.beat().then((action: LiveHeartbeatAction) => {
        if (closed) return;
        if (action === "close") {
          closed = true;
          clearInterval(timer);
          log.push("close");
        } else if (action === "ping") log.push("seen");
      });
    }, LIVE_HEARTBEAT_INTERVAL_MS);
    return {
      log,
      close: () => {
        closed = true;
        clearInterval(timer);
      },
    };
  }

  async function pings(count: number) {
    await vi.advanceTimersByTimeAsync(LIVE_HEARTBEAT_INTERVAL_MS * count);
  }

  it("checks once every LIVE_ACTOR_CHECK_EVERY_PINGS pings, from a random place in the cycle", async () => {
    expect(LIVE_ACTOR_CHECK_EVERY_PINGS).toBe(4);
    const firstCheck = (random: number) => {
      const check = vi.fn(async (): Promise<LiveActorCheck> => "same");
      return { check, live: stream({ check, random: () => random }) };
    };

    // At the start of the cycle the first check comes on the 4th ping...
    const early = firstCheck(0);
    await pings(3);
    expect(early.check).not.toHaveBeenCalled();
    await pings(1);
    expect(early.check).toHaveBeenCalledTimes(1);
    await pings(4);
    expect(early.check).toHaveBeenCalledTimes(2);
    expect(early.live.log).toEqual(
      Array.from({ length: 8 }, () => ["ping", "seen"]).flat(),
    );
    early.live.close();

    // ...at its end, on the first.
    const late = firstCheck(0.99);
    await pings(1);
    expect(late.check).toHaveBeenCalledTimes(1);
    await pings(4);
    expect(late.check).toHaveBeenCalledTimes(2);
    late.live.close();
  });

  it("closes on a definite change, with no markSeen", async () => {
    const check = vi.fn(async (): Promise<LiveActorCheck> => "changed");
    const live = stream({ check, random: () => 0 });
    await pings(8);
    expect(check).toHaveBeenCalledTimes(1);
    expect(live.log).toEqual([
      ...["ping", "seen", "ping", "seen", "ping", "seen"],
      ...["ping", "close"],
    ]);
  });

  it("keeps the stream open on a failure that says nothing, without marking the viewer seen", async () => {
    const results: LiveActorCheck[] = ["unknown", "same"];
    const check = vi.fn(async () => results.shift() ?? "same");
    const live = stream({ check, random: () => 0.99 });
    await pings(5);
    expect(check).toHaveBeenCalledTimes(2);
    expect(live.log).toEqual([
      "ping",
      ...Array.from({ length: 4 }, () => ["ping", "seen"]).flat(),
    ]);
    live.close();
  });

  it("treats a check that throws as one that says nothing", async () => {
    const live = stream({
      check: () => Promise.reject(new Error("bug")),
      random: () => 0.99,
    });
    await pings(1);
    expect(live.log).toEqual(["ping"]);
    live.close();
  });

  it("keeps pinging while a slow check is still running", async () => {
    let release: (result: LiveActorCheck) => void = () => undefined;
    const check = vi.fn(
      () => new Promise<LiveActorCheck>((resolve) => (release = resolve)),
    );
    const live = stream({ check, random: () => 0.99 });
    await pings(3);
    expect(check).toHaveBeenCalledTimes(1);
    expect(live.log).toEqual(["ping", "ping", "seen", "ping", "seen"]);
    release("same");
    await vi.advanceTimersByTimeAsync(0);
    expect(live.log.at(-1)).toBe("seen");
    live.close();
  });

  it("never runs two checks at once", async () => {
    let release: (result: LiveActorCheck) => void = () => undefined;
    const check = vi.fn(
      () => new Promise<LiveActorCheck>((resolve) => (release = resolve)),
    );
    const schedule = createLiveActorSchedule({
      check,
      every: 1,
      random: () => 0,
    });
    const first = schedule.beat();
    await expect(schedule.beat()).resolves.toBe("ping");
    expect(check).toHaveBeenCalledTimes(1);
    release("same");
    await expect(first).resolves.toBe("ping");
    void schedule.beat();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("does nothing when the check answers after the stream closed", async () => {
    let release: (result: LiveActorCheck) => void = () => undefined;
    const check = vi.fn(
      () => new Promise<LiveActorCheck>((resolve) => (release = resolve)),
    );
    const live = stream({ check, random: () => 0.99 });
    await pings(1);
    expect(check).toHaveBeenCalledTimes(1);
    live.close();
    release("changed");
    await vi.advanceTimersByTimeAsync(0);
    expect(live.log).toEqual(["ping"]);
  });
});
