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
]);
