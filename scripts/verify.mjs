// `pnpm verify`: AGENTS.md's verification checklist minus the build, with its
// steps run side by side instead of one after another (deploy.sh runs it
// before every build). `nuxt prepare` goes first and alone: it rewrites
// .nuxt/, which ESLint's config and vue-tsc's project references read, so the
// type check runs as `typecheck:tsc` (what `nuxt typecheck` runs once it has
// prepared). Each step's output is printed whole when it ends, so the logs of
// two steps never interleave. VERIFY_SERIAL=1 runs the steps one at a time,
// for a test that only fails under load.
//
// A pass leaves the hash of the tree it checked in VERIFIED_TREE_FILE (see
// treeHash), only when the tree did not change while it ran, so deploy.sh can
// skip verifying the very same tree again. `node scripts/verify.mjs
// --tree-hash` prints that hash and verifies nothing: deploy.sh asks it here,
// so both sides always work it out the same way.
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const VERIFIED_TREE_FILE = "node_modules/.cache/verify/tree";
// Where every project of `vue-tsc -b` keeps its incremental build info
// (nuxt.config.ts `typescript`, tsconfig.scripts.json), and the stamp of the
// checker that wrote it, in `nuxt typecheck`'s format so both agree.
const TSC_CACHE_DIR = "node_modules/.cache/tsc";
const TSC_STAMP = join(TSC_CACHE_DIR, "checker.stamp");

/** `vue-tsc@x+typescript@y`, as `nuxt typecheck` keys its build info; null when unknown. */
function checkerKey() {
  try {
    const vueTsc = realpathSync("node_modules/vue-tsc/package.json");
    const typescript = createRequire(vueTsc).resolve("typescript/package.json");
    return [vueTsc, typescript]
      .map((file) => JSON.parse(readFileSync(file, "utf8")))
      .map(({ name, version }) => `${name}@${version}`)
      .join("+");
  } catch {
    return null;
  }
}

/**
 * Drops the build info another vue-tsc or TypeScript wrote: `vue-tsc -b`
 * trusts it as long as the files did not change, so after an upgrade it would
 * keep the old checker's verdict on every unchanged file.
 */
function discardStaleBuildInfo() {
  const key = checkerKey();
  if (!key) return;
  let stamp = null;
  try {
    stamp = readFileSync(TSC_STAMP, "utf8");
  } catch {
    // No stamp yet: whatever is there is of unknown origin.
  }
  if (stamp === key) return;
  mkdirSync(TSC_CACHE_DIR, { recursive: true });
  for (const file of readdirSync(TSC_CACHE_DIR)) {
    if (file.endsWith(".tsbuildinfo")) rmSync(join(TSC_CACHE_DIR, file));
  }
  writeFileSync(TSC_STAMP, key);
}

/**
 * The git tree of the working directory as it is, uncommitted and untracked
 * files included (ignored ones left out), built in a copy of the index so the
 * real one is never touched. Null when git cannot tell.
 */
function treeHash() {
  const indexPath = spawnSync("git", ["rev-parse", "--git-path", "index"], {
    encoding: "utf8",
  });
  if (indexPath.status !== 0) return null;
  const index = join(tmpdir(), `verify-index-${process.pid}`);
  try {
    copyFileSync(resolve(indexPath.stdout.trim()), index);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    const add = spawnSync("git", ["add", "-A"], { env, encoding: "utf8" });
    if (add.status !== 0) return null;
    const tree = spawnSync("git", ["write-tree"], { env, encoding: "utf8" });
    return tree.status === 0 ? tree.stdout.trim() : null;
  } catch {
    return null;
  } finally {
    rmSync(index, { force: true });
  }
}

// deploy.sh's question: the hash alone on stdout, exit 1 when git cannot tell.
if (process.argv.includes("--tree-hash")) {
  const tree = treeHash();
  if (!tree) process.exit(1);
  process.stdout.write(`${tree}\n`);
  process.exit(0);
}

const PREPARE = "pnpm exec nuxt prepare";
const serial = process.env.VERIFY_SERIAL === "1";
// ESLint lints in worker threads only when it has no cache yet (package.json
// `lint` keeps it in node_modules/.cache/eslint/): each worker loads the
// whole config again, which costs more than a warm run saves (measured on a
// busy 16-core PC: 17 to 24 s on one thread, 31 to 47 s on 2, 36 to 58 s on
// `auto`), while a cold run went from 150-220 s on one thread to 105-140 s
// on 2 and 70-90 s on `auto` (half the cores, 8 here). Side by side with
// vue-tsc and Vitest it gets 2. A cache that a new config or plugin version
// invalidates still counts as warm: that run is slow once.
const ESLINT_CACHE_DIR = "node_modules/.cache/eslint";
function lintConcurrency() {
  let cached = false;
  try {
    cached = readdirSync(ESLINT_CACHE_DIR).length > 0;
  } catch {
    // No cache directory: a cold run.
  }
  if (cached) return "";
  return serial ? " --concurrency auto" : " --concurrency 2";
}
// Each step is a script of package.json, but side by side the tests run with
// half the cores instead of all but one: vue-tsc and ESLint use one core each,
// and Vitest starving them made the whole run some 40 % slower.
const STEPS = [
  ["typecheck:tsc"],
  ["lint", `pnpm run -s lint${lintConcurrency()}`],
  ["format:check"],
  ["i18n:check"],
  ["i18n:audit-identical"],
  // Every key of es.json is reached by the code (ARQ-37), about a second.
  ["i18n:unused"],
  // .env.example names every variable server/utils/core/env.ts reads (ARQ-44).
  ["env:check"],
  ["test", serial ? undefined : "pnpm exec vitest run --maxWorkers=50%"],
].map(([label, command]) => ({
  label,
  command: command ?? `pnpm run -s ${label}`,
}));
const colour = process.stdout.isTTY ? { FORCE_COLOR: "1" } : {};

/** Runs a command through the shell, its output kept until it ends. */
function run(label, command, env = {}) {
  const started = Date.now();
  return new Promise((resolve) => {
    const chunks = [];
    const child = spawn(command, {
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...colour, ...env },
    });
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    const finish = (code) => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      const ok = code === 0;
      const output = Buffer.concat(chunks).toString().trimEnd();
      process.stdout.write(
        `== ${label}: ${ok ? "ok" : `FAILED (exit ${code})`} in ${seconds} s ==\n`,
      );
      if (output) process.stdout.write(`${output}\n\n`);
      resolve({ label, ok, seconds });
    };
    child.on("error", (error) => {
      chunks.push(Buffer.from(String(error)));
      finish(1);
    });
    child.on("close", (code) => finish(code ?? 1));
  });
}

const started = Date.now();
const treeBefore = treeHash();
// Same NODE_ENV as `nuxt typecheck` gives its own prepare.
const prepared = await run("nuxt prepare", PREPARE, {
  NODE_ENV: process.env.NODE_ENV || "production",
});
if (!prepared.ok) process.exit(1);
discardStaleBuildInfo();

const results = [];
if (serial) {
  for (const step of STEPS) results.push(await run(step.label, step.command));
} else {
  results.push(
    ...(await Promise.all(STEPS.map((step) => run(step.label, step.command)))),
  );
}

const total = ((Date.now() - started) / 1000).toFixed(1);
const failed = results.filter((result) => !result.ok);
process.stdout.write(
  `${results.map((r) => `  ${r.ok ? "ok    " : "FAILED"} ${r.label} (${r.seconds} s)`).join("\n")}\n`,
);
if (failed.length > 0) {
  process.stdout.write(
    `verify failed in ${total} s: ${failed.map((r) => r.label).join(", ")}\n`,
  );
  process.exit(1);
}
process.stdout.write(`verify passed in ${total} s\n`);
if (treeBefore && treeHash() === treeBefore) {
  mkdirSync(dirname(VERIFIED_TREE_FILE), { recursive: true });
  writeFileSync(VERIFIED_TREE_FILE, `${treeBefore}\n`);
}
