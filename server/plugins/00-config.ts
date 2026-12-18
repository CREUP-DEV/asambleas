import { bootConfigProblems } from "../utils/core/env";
import { logWarn } from "../utils/core/logger";

/**
 * The configuration checked once at boot (ARQ-44), first of the plugins
 * (Nitro runs them in the order of their file names): a production server
 * without NUXT_SITE_URL, or with one that is not a URL, stops here with a
 * ConfigError instead of writing localhost into every email; outside
 * production it falls back to `http://localhost:3000`. Then one warning for
 * each switch set to a word the readers do not know (they take its default)
 * and one for the BETTER_AUTH_* variables set, which the app ignores and
 * better-auth may still read (core/env.ts, `bootConfigProblems`).
 */
export function checkBootConfig(): void {
  const { unknownSwitches, betterAuthVariables } = bootConfigProblems();
  for (const { variable, default: defaultValue } of unknownSwitches) {
    logWarn("config.switch", {
      variable,
      reason: "not true/false/1/0/yes/no/on/off; its default applies",
      default: defaultValue,
    });
  }
  if (betterAuthVariables.length > 0) {
    logWarn("config.betterAuth", {
      variables: betterAuthVariables,
      reason:
        "remove them: the app takes APP_SECRET and NUXT_SITE_URL, and better-auth may still read these",
    });
  }
}

export default defineNitroPlugin(() => {
  checkBootConfig();
});
