import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigError } from "../../shared/utils/config";

// The plugin file calls Nitro's auto-imported `defineNitroPlugin` when it
// loads; outside Nitro it only has to hand the plugin function back.
vi.stubGlobal("defineNitroPlugin", (plugin: unknown) => plugin);
const logWarn = vi.fn();
vi.mock("../utils/core/logger", () => ({ logWarn }));

const { default: plugin } = await import("./00-config");

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  logWarn.mockClear();
  vi.stubEnv("NUXT_SITE_URL", "https://a.example");
  for (const name of [
    "NUXT_SMTP_SECURE",
    "NUXT_DRIVE_SYNC",
    "NUXT_INTRANET_ROSTER_SYNC",
    "BETTER_AUTH_URL",
    "BETTER_AUTH_SECRET",
    "BETTER_AUTH_SECRETS",
    "BETTER_AUTH_TRUSTED_ORIGINS",
  ]) {
    vi.stubEnv(name, undefined);
  }
});

const boot = plugin as unknown as () => void;

describe("the boot configuration check", () => {
  it("stops a production server without NUXT_SITE_URL", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NUXT_SITE_URL", "");
    expect(boot).toThrow(ConfigError);
  });

  it("lets development fall back to localhost, silently", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NUXT_SITE_URL", undefined);
    expect(boot).not.toThrow();
    expect(logWarn).not.toHaveBeenCalled();
  });

  it("warns once of each unknown switch and of the BETTER_AUTH_* set", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NUXT_SMTP_SECURE", "tls");
    vi.stubEnv("BETTER_AUTH_SECRET", "s3cr3t");
    boot();
    expect(logWarn).toHaveBeenCalledTimes(2);
    expect(logWarn).toHaveBeenCalledWith(
      "config.switch",
      expect.objectContaining({ variable: "NUXT_SMTP_SECURE", default: false }),
    );
    expect(logWarn).toHaveBeenCalledWith(
      "config.betterAuth",
      expect.objectContaining({ variables: ["BETTER_AUTH_SECRET"] }),
    );
    expect(JSON.stringify(logWarn.mock.calls)).not.toContain("s3cr3t");
  });
});
