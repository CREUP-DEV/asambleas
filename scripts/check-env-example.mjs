// `pnpm env:check` (a step of `pnpm verify`, ARQ-44): every environment
// variable the server reads is named in .env.example, so a new one cannot be
// left out of it. The server reads the environment only in
// server/utils/core/env.ts (ESLint refuses `process.env` elsewhere in
// server/), where each variable is written out as `env.NAME`; a variable
// counts as listed when .env.example names it anywhere, set or in a comment
// (the ones nobody sets in .env, such as NODE_ENV, are named in a comment).
// One way only: .env.example may list more (the compose's, the deploy's).
import { readFileSync } from "node:fs";

const ENV_MODULE = "server/utils/core/env.ts";
const EXAMPLE = ".env.example";

/** The variables a source reads as `env.NAME` or `env["NAME"]`. */
function readVariables(source) {
  const names = new Set();
  for (const match of source.matchAll(
    /\benv(?:\.([A-Z][A-Z0-9_]*)|\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\])/g,
  )) {
    names.add(match[1] ?? match[2]);
  }
  return [...names].sort();
}

/** The variables `readVariables` finds that `example` never names. */
function missingFromExample(variables, example) {
  return variables.filter(
    (name) => !new RegExp(`(?<![A-Z0-9_])${name}(?![A-Z0-9_])`).test(example),
  );
}

const variables = readVariables(readFileSync(ENV_MODULE, "utf8"));
if (variables.length === 0) {
  console.error(`${ENV_MODULE}: no variable found; has the module moved?`);
  process.exit(1);
}
const missing = missingFromExample(variables, readFileSync(EXAMPLE, "utf8"));
if (missing.length > 0) {
  console.error(
    `${EXAMPLE} does not name ${missing.join(", ")}, read in ${ENV_MODULE}. ` +
      "Add each one (commented if it has no local value) and to the table of " +
      "DEPLOYMENT.md, «Variables de entorno».",
  );
  process.exit(1);
}
console.log(
  `${EXAMPLE} names the ${String(variables.length)} variables ${ENV_MODULE} reads.`,
);
