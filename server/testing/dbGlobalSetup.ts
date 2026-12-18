// Vitest's globalSetup for the suites on a real database (`*.db.test.ts`,
// ARQ-46, MAN-3), registered by vitest.config.ts only with DB_TEST set
// (`pnpm test:db`). Before any suite runs it makes the scratch database
// afresh: it drops it if a run left it behind, creates it, applies every
// migration (ops/migrate.mjs, as a deploy does) and seeds it (drizzle/seed.ts
// with SEED_DEMO=1: the RBAC catalog, the calendar rules and the demo's 80.ª
// AGO, 35.ª AGE and their members; no account). Each test file then reads
// its URL as DATABASE_URL (./dbEnv.ts). At the end it drops the database.
//
// Which database: TEST_DATABASE_URL, or else DATABASE_URL's server and
// credentials with `_test` after the database's name (`creup_asambleas` →
// `creup_asambleas_test`). It refuses any name isScratchDatabase does not
// accept, so the development database is never dropped; it creates and drops
// through the server's `postgres` database, never connecting to that one.
import "dotenv/config";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import type { TestProject } from "vitest/node";
import { databaseName, isScratchDatabase } from "./db";

declare module "vitest" {
  export interface ProvidedContext {
    /** The scratch database's URL, set by this setup (./dbEnv.ts reads it). */
    testDatabaseUrl: string;
  }
}

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The URL of the scratch database the run makes (see the header). */
export function testDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.TEST_DATABASE_URL?.trim();
  if (explicit) return explicit;
  const base = env.DATABASE_URL?.trim();
  if (!base) {
    throw new Error(
      "DB_TEST needs TEST_DATABASE_URL, or DATABASE_URL to derive it from",
    );
  }
  const url = new URL(base);
  const name = databaseName(base);
  if (!name) throw new Error("DATABASE_URL names no database");
  url.pathname = `/${encodeURIComponent(`${name}_test`)}`;
  return url.toString();
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** Runs a statement on the server's `postgres` database. */
async function onServer(url: string, statement: string): Promise<void> {
  const admin = new URL(url);
  admin.pathname = "/postgres";
  admin.search = "";
  const client = new Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/** Runs a Node script of the repository on the scratch database. */
function runScript(args: string[], url: string, extra: NodeJS.ProcessEnv) {
  execFileSync(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, ...extra, DATABASE_URL: url },
    stdio: ["ignore", "ignore", "inherit"],
  });
}

export default async function setup(project: TestProject) {
  const url = testDatabaseUrl();
  const name = databaseName(url);
  if (!isScratchDatabase(name)) {
    throw new Error(
      `DB_TEST runs only on a scratch or test database (its name has a segment scratch or test); TEST_DATABASE_URL names ${name ?? "none"}`,
    );
  }
  const drop = () =>
    onServer(
      url,
      `DROP DATABASE IF EXISTS ${quoteIdentifier(name)} WITH (FORCE)`,
    );
  await drop();
  await onServer(url, `CREATE DATABASE ${quoteIdentifier(name)}`);
  runScript(["ops/migrate.mjs"], url, {});
  runScript(["--import", "tsx", "drizzle/seed.ts"], url, { SEED_DEMO: "1" });

  project.provide("testDatabaseUrl", url);
  return drop;
}
