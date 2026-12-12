import { afterEach, describe, expect, it } from "vitest";
import { sessionElapsedSeconds } from "~/composables/session/sessionModel";
import {
  SERVER_CLOCK_SAMPLES,
  readyServerNow,
  recordServerTime,
  resetServerClock,
  serverClockOffset,
  serverClockSample,
  useServerClockOffset,
} from "./serverClock";

afterEach(resetServerClock);

describe("serverClockSample (SAL-9)", () => {
  it("reads the server's time as a number or as the ping's string", () => {
    expect(serverClockSample(1_000_000, 940_000)).toBe(60_000);
    expect(serverClockSample("1000000", 1_030_000)).toBe(-30_000);
  });

  it("drops a malformed time", () => {
    expect(serverClockSample("", 1)).toBeNull();
    expect(serverClockSample("abc", 1)).toBeNull();
    expect(serverClockSample(null, 1)).toBeNull();
    expect(serverClockSample({}, 1)).toBeNull();
    expect(serverClockSample(-5, 1)).toBeNull();
    expect(serverClockSample(Number.NaN, 1)).toBeNull();
    // Weeks away is not a clock.
    expect(
      serverClockSample(Date.UTC(2026, 0, 1), Date.UTC(2026, 11, 12)),
    ).toBeNull();
  });
});

describe("readyServerNow", () => {
  it("reads the server's time from the ready event, if it carries one", () => {
    expect(readyServerNow('{"assemblyId":"a","serverNow":123}')).toBe(123);
    expect(readyServerNow('{"assemblyId":"a"}')).toBeNull();
    expect(readyServerNow("not json")).toBeNull();
    expect(readyServerNow(undefined)).toBeNull();
  });
});

describe("serverClockOffset", () => {
  it("takes the highest sample: the delay only lowers them", () => {
    expect(serverClockOffset([58_000, 59_500, 57_200])).toBe(59_500);
    expect(serverClockOffset([-40_300, -40_100, -41_000])).toBe(-40_100);
  });

  it("leaves a well set clock alone", () => {
    expect(serverClockOffset([])).toBe(0);
    expect(serverClockOffset([-300, -900, 1_200])).toBe(0);
  });
});

describe("recordServerTime", () => {
  it("keeps the last samples and ignores malformed pings", () => {
    const offset = useServerClockOffset();
    recordServerTime(160_000, 100_000);
    expect(offset.value).toBe(60_000);
    recordServerTime("not a time", 100_000);
    expect(offset.value).toBe(60_000);
    // The device's clock is set right: once the old samples leave the
    // window, the offset goes back to 0.
    for (let i = 0; i < SERVER_CLOCK_SAMPLES; i++) {
      recordServerTime(200_000 + i, 200_400 + i);
    }
    expect(offset.value).toBe(0);
  });

  it("counts a turn from the server's start on a device a minute behind", () => {
    const startedAt = "2026-12-12T10:00:00.000Z";
    const serverNow = Date.parse("2026-12-12T10:01:30.000Z");
    const deviceNow = serverNow - 60_000;
    recordServerTime(serverNow, deviceNow);
    const offset = useServerClockOffset();
    expect(sessionElapsedSeconds(startedAt, deviceNow)).toBe(30);
    expect(sessionElapsedSeconds(startedAt, deviceNow + offset.value)).toBe(90);
  });
});
