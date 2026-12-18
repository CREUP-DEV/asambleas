// @ts-check
import withNuxt from "./.nuxt/eslint.config.mjs";
import eslintConfigPrettier from "eslint-config-prettier/flat";

// .sim77 is local scratch (git-excluded): never block pnpm verify.
// Formatting is oxfmt's (`pnpm format:check`); eslint-config-prettier only
// turns off the rules that would fight it.
export default withNuxt([
  { ignores: [".sim77/", "public/autofirma/"] },
  eslintConfigPrettier,
  // AGENTS.md, "Import shared/ from app/": the app imports shared/ through
  // the `~~/shared/...` alias, never a relative path (a relative one once
  // broke `pnpm build` in Nitro while lint, types and tests passed). The
  // server imports it relatively on purpose, so only app/ is checked. Raw
  // `$fetch` calls are refused by readRetry.test.ts. ESLint keeps one set of
  // options per rule: a later `no-restricted-imports` for app/ files must
  // repeat this pattern.
  {
    files: ["app/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^\\.{1,2}/(?:.*/)?shared/",
              message: "Import shared/ through the ~~/shared/... alias.",
            },
          ],
        },
      ],
    },
  },
  // AGENTS.md, Repository Map (ARQ-39): domain/ reaches live/ only through
  // its named entry points (the NOTIFY sender live/notify, the audience it
  // stamps, and the in-memory publishers: presence, online, scroll and the
  // projection's control); the stream side (hub, sse, streams, the pushes,
  // liveState) reads domain/, never the other way round. Nor does domain/
  // import a route, a plugin, a section guard or a middleware. Type imports
  // count too (the core rule cannot tell them apart): take a live type from
  // live/notify. Tests may import anything. No other `no-restricted-imports`
  // block matches these files; one that does must repeat these patterns.
  {
    files: ["server/utils/domain/**"],
    ignores: ["server/utils/domain/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex:
                "^\\.\\./live/(?!(?:notify|audience|presence|online|scroll|projectionControl)$)",
              message:
                "domain/ reaches live/ only through live/notify and the in-memory publishers (AGENTS.md, Repository Map).",
            },
            {
              regex: "^(?:\\.\\./)+(?:api|plugins|handlers|middleware|routes)/",
              message:
                "domain/ never imports a route, a plugin, a section guard or a middleware.",
            },
          ],
        },
      ],
    },
  },
  // AGENTS.md, Shared Helpers (ARQ-44): the server reads the environment
  // only through server/utils/core/env.ts, where each variable keeps its
  // one rule and .env.example lists it (scripts/check-env-example.mjs).
  // Tests and the test helpers of server/testing/ set and read it freely.
  // No other `no-restricted-properties` block matches these files; one that
  // does must repeat this entry.
  {
    files: ["server/**"],
    ignores: [
      "server/utils/core/env.ts",
      "server/**/*.test.ts",
      "server/testing/**",
    ],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "process",
          property: "env",
          message:
            "Read the environment through server/utils/core/env.ts (ARQ-44).",
        },
      ],
    },
  },
]);
