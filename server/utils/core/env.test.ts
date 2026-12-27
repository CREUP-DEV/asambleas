import { describe, expect, it } from "vitest";
import { ConfigError } from "../../../shared/utils/config";
import {
  appSecret,
  authBaseUrl,
  bootConfigProblems,
  databaseMaxConnections,
  databaseUrl,
  exportStorageDir,
  fingerprintSecret,
  googleClient,
  initialAdminEmail,
  intranetApiToken,
  intranetApiUrlSetting,
  isDriveSyncSwitchOn,
  isProduction,
  isRosterSyncSwitchOn,
  nitroShutdownDisabled,
  pickEnv,
  readSmtpConfig,
  readSwitch,
  requireDatabaseUrl,
  roleApiUrlSetting,
  sessionRevokeToken,
  siteOrigin,
  timeZone,
  uploadStorageDir,
} from "./env";

// Each reader's rule for its variable: blank, spaces, default and how it
// fails (ARQ-44).

describe("pickEnv", () => {
  it("copies the listed variables that are set, as they are", () => {
    expect(
      pickEnv(["PATH", "TZ", "HOME"], { PATH: "/bin", TZ: "", OTHER: "x" }),
    ).toStrictEqual({ PATH: "/bin", TZ: "" });
  });
});

describe("runtime", () => {
  it("is production only for NODE_ENV=production", () => {
    expect(isProduction({ NODE_ENV: "production" })).toBe(true);
    expect(isProduction({ NODE_ENV: " production" })).toBe(false);
    expect(isProduction({})).toBe(false);
  });

  it("takes any non-empty NITRO_SHUTDOWN_DISABLED as off", () => {
    expect(nitroShutdownDisabled({ NITRO_SHUTDOWN_DISABLED: "false" })).toBe(
      true,
    );
    expect(nitroShutdownDisabled({ NITRO_SHUTDOWN_DISABLED: "" })).toBe(false);
  });

  it("reads TZ trimmed, Europe/Madrid when blank", () => {
    expect(timeZone({ TZ: " UTC " })).toBe("UTC");
    expect(timeZone({ TZ: " " })).toBe("Europe/Madrid");
    expect(timeZone({ TZ: "" })).toBe("Europe/Madrid");
    expect(timeZone({})).toBe("Europe/Madrid");
  });
});

describe("sessionRevokeToken", () => {
  it("is null unless it has at least 32 characters, trimmed", () => {
    const token = "a".repeat(32);
    expect(sessionRevokeToken({ SESSION_REVOKE_TOKEN: ` ${token} ` })).toBe(
      token,
    );
    expect(sessionRevokeToken({ SESSION_REVOKE_TOKEN: "a".repeat(31) })).toBe(
      null,
    );
    expect(sessionRevokeToken({ SESSION_REVOKE_TOKEN: " " })).toBeNull();
    expect(sessionRevokeToken({})).toBeNull();
  });
});

describe("switches", () => {
  it.each([
    ["true", true],
    [" TRUE ", true],
    ["1", true],
    ["Yes", true],
    ["on", true],
    ["false", false],
    [" False ", false],
    ["0", false],
    ["NO", false],
    ["off", false],
  ])("reads %p as %s, whatever the default", (value, expected) => {
    expect(readSwitch(value, true)).toBe(expected);
    expect(readSwitch(value, false)).toBe(expected);
  });

  it.each([undefined, "", "  ", "enabled", "2", "truee"])(
    "takes the default for %p",
    (value) => {
      expect(readSwitch(value, true)).toBe(true);
      expect(readSwitch(value, false)).toBe(false);
    },
  );

  it("keeps each switch's default", () => {
    expect(isRosterSyncSwitchOn({})).toBe(true);
    expect(isRosterSyncSwitchOn({ NUXT_INTRANET_ROSTER_SYNC: " False " })).toBe(
      false,
    );
    expect(isRosterSyncSwitchOn({ NUXT_INTRANET_ROSTER_SYNC: "0" })).toBe(
      false,
    );
    expect(isDriveSyncSwitchOn({})).toBe(true);
    expect(isDriveSyncSwitchOn({ NUXT_DRIVE_SYNC: "off" })).toBe(false);
    expect(isDriveSyncSwitchOn({ NUXT_DRIVE_SYNC: "maybe" })).toBe(true);
    const smtp = { NUXT_SMTP_HOST: "smtp", NUXT_SMTP_FROM_EMAIL: "a@b.es" };
    expect(readSmtpConfig(smtp)?.secure).toBe(false);
    expect(readSmtpConfig({ ...smtp, NUXT_SMTP_SECURE: "true" })).toMatchObject(
      { secure: true, port: 465 },
    );
    expect(readSmtpConfig({ ...smtp, NUXT_SMTP_SECURE: "1" })?.secure).toBe(
      true,
    );
    expect(readSmtpConfig({ ...smtp, NUXT_SMTP_SECURE: "maybe" })?.secure).toBe(
      false,
    );
  });
});

describe("database", () => {
  it("reads DATABASE_URL trimmed, and requires it trimmed", () => {
    expect(databaseUrl({ DATABASE_URL: " postgres://x " })).toBe(
      "postgres://x",
    );
    expect(databaseUrl({ DATABASE_URL: " " })).toBeUndefined();
    expect(databaseUrl({})).toBeUndefined();
    expect(requireDatabaseUrl({ DATABASE_URL: " postgres://x " })).toBe(
      "postgres://x",
    );
    expect(() => requireDatabaseUrl({ DATABASE_URL: " " })).toThrow(
      ConfigError,
    );
  });

  it("reads the pool size, null when blank, ConfigError when not a positive integer", () => {
    expect(databaseMaxConnections({ DATABASE_MAX_CONNECTIONS: " 7 " })).toBe(7);
    expect(databaseMaxConnections({ DATABASE_MAX_CONNECTIONS: " " })).toBe(
      null,
    );
    expect(databaseMaxConnections({})).toBe(null);
    expect(() =>
      databaseMaxConnections({ DATABASE_MAX_CONNECTIONS: "0" }),
    ).toThrow(ConfigError);
  });
});

describe("public origin and auth", () => {
  it("takes NUXT_SITE_URL as better-auth's base, never BETTER_AUTH_URL", () => {
    expect(
      authBaseUrl({
        BETTER_AUTH_URL: "https://a.example",
        NUXT_SITE_URL: "https://b.example",
      }),
    ).toBe("https://b.example/");
    expect(authBaseUrl({ BETTER_AUTH_URL: "https://a.example" })).toBe(
      undefined,
    );
    expect(authBaseUrl({})).toBeUndefined();
    expect(() => authBaseUrl({ NUXT_SITE_URL: "not a url" })).toThrow(
      ConfigError,
    );
  });

  it("gives the site origin without trailing slashes, localhost by default", () => {
    expect(siteOrigin({ NUXT_SITE_URL: "https://a.example/" })).toBe(
      "https://a.example",
    );
    expect(siteOrigin({ NUXT_SITE_URL: " " })).toBe("http://localhost:3000");
    expect(siteOrigin({ NODE_ENV: "test" })).toBe("http://localhost:3000");
    expect(() => siteOrigin({ NUXT_SITE_URL: "nope" })).toThrow(ConfigError);
  });

  it("requires the site origin in production", () => {
    expect(() => siteOrigin({ NODE_ENV: "production" })).toThrow(
      /NUXT_SITE_URL.*NODE_ENV=production/,
    );
    expect(() =>
      siteOrigin({ NODE_ENV: "production", NUXT_SITE_URL: "  " }),
    ).toThrow(ConfigError);
    expect(
      siteOrigin({
        NODE_ENV: "production",
        NUXT_SITE_URL: "https://a.example",
      }),
    ).toBe("https://a.example");
  });

  it("requires APP_SECRET and the Google client, in that order", () => {
    expect(appSecret({ APP_SECRET: " s " })).toBe("s");
    expect(() => appSecret({})).toThrow(/APP_SECRET/);
    expect(
      googleClient({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" }),
    ).toEqual({ clientId: "id", clientSecret: "secret" });
    expect(() => googleClient({})).toThrow(/GOOGLE_CLIENT_ID/);
    expect(() => googleClient({ GOOGLE_CLIENT_ID: "id" })).toThrow(
      /GOOGLE_CLIENT_SECRET/,
    );
  });

  it("keys the log references with APP_SECRET alone", () => {
    expect(
      fingerprintSecret({ BETTER_AUTH_SECRET: "b", APP_SECRET: " a " }),
    ).toBe("a");
    expect(fingerprintSecret({ APP_SECRET: " " })).toBeUndefined();
    expect(fingerprintSecret({ BETTER_AUTH_SECRET: "b" })).toBeUndefined();
  });

  it("lowercases and trims the initial admin", () => {
    expect(initialAdminEmail({ INITIAL_ADMIN_EMAIL: " Admin@X.es " })).toBe(
      "admin@x.es",
    );
    expect(initialAdminEmail({})).toBe("");
  });
});

describe("storage", () => {
  it("reads an empty directory as unset, spaces kept", () => {
    expect(uploadStorageDir({ UPLOAD_STORAGE_DIR: "" })).toBe(null);
    expect(uploadStorageDir({ UPLOAD_STORAGE_DIR: "/d" })).toBe("/d");
    expect(exportStorageDir({ EXPORT_STORAGE_DIR: "" })).toBe(null);
    expect(exportStorageDir({ EXPORT_STORAGE_DIR: " " })).toBe(" ");
  });
});

describe("intranet", () => {
  it("trims the URLs and the token; a blank token is none", () => {
    expect(
      intranetApiUrlSetting({ NUXT_INTRANET_API_URL: " https://i " }),
    ).toBe("https://i");
    expect(roleApiUrlSetting({})).toBeUndefined();
    expect(intranetApiToken({ NUXT_INTRANET_API_TOKEN: " t " })).toBe("t");
    expect(intranetApiToken({ NUXT_INTRANET_API_TOKEN: " " })).toBe(null);
  });
});

describe("bootConfigProblems", () => {
  const site = { NUXT_SITE_URL: "https://a.example" };

  it("finds nothing in a clean environment", () => {
    expect(
      bootConfigProblems({
        ...site,
        NODE_ENV: "production",
        NUXT_SMTP_SECURE: "true",
        NUXT_DRIVE_SYNC: "",
      }),
    ).toStrictEqual({ unknownSwitches: [], betterAuthVariables: [] });
  });

  it("throws when production has no site origin, not elsewhere", () => {
    expect(() => bootConfigProblems({ NODE_ENV: "production" })).toThrow(
      ConfigError,
    );
    expect(() => bootConfigProblems({ NODE_ENV: "development" })).not.toThrow();
    expect(() => bootConfigProblems({ NUXT_SITE_URL: "nope" })).toThrow(
      ConfigError,
    );
  });

  it("lists the switches it cannot read with their defaults", () => {
    expect(
      bootConfigProblems({
        ...site,
        NUXT_SMTP_SECURE: "ssl",
        NUXT_INTRANET_ROSTER_SYNC: "disabled",
        NUXT_DRIVE_SYNC: " OFF ",
      }).unknownSwitches,
    ).toStrictEqual([
      { variable: "NUXT_SMTP_SECURE", default: false },
      { variable: "NUXT_INTRANET_ROSTER_SYNC", default: true },
    ]);
  });

  it("names the BETTER_AUTH_* variables set, never their values", () => {
    const problems = bootConfigProblems({
      ...site,
      BETTER_AUTH_URL: "https://b.example",
      BETTER_AUTH_SECRET: " ",
      BETTER_AUTH_SECRETS: "1:secret-value",
    });
    expect(problems.betterAuthVariables).toStrictEqual([
      "BETTER_AUTH_URL",
      "BETTER_AUTH_SECRETS",
    ]);
    expect(JSON.stringify(problems)).not.toContain("secret-value");
  });
});
