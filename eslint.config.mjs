// @ts-check
import withNuxt from "./.nuxt/eslint.config.mjs";
import eslintConfigPrettier from "eslint-config-prettier/flat";

// .sim77 is local scratch (git-excluded): never block pnpm verify.
// Formatting is oxfmt's (`pnpm format:check`); eslint-config-prettier only
// turns off the rules that would fight it.
export default withNuxt([
  { ignores: [".sim77/", "public/autofirma/"] },
  eslintConfigPrettier,
]);
