import "dotenv/config";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const scriptFile = fileURLToPath(import.meta.url);
const migrationsFolder = resolve(scriptDir, "..", "drizzle");
const MIGRATIONS_ADVISORY_LOCK_ID = 8_821_144;
const MIGRATION_TIME_ZONE = process.env.TZ?.trim() || "Europe/Madrid";
// How long a migration waits for a table lock before giving up. A DDL such as
// ALTER TABLE takes ACCESS EXCLUSIVE, and while it waits behind an open
// transaction it heads the lock queue: every later query on that table waits
// behind it, `users` included, which better-auth reads on every request, so
// the running app would stall up to its own statement_timeout (30 s,
// server/db/index.ts). After 5 s the migration fails instead: Drizzle applies
// all pending migrations in one transaction, so it rolls back whole and none
// is recorded, `scripts/deploy.sh` stops before replacing the container, and
// the deploy can simply be run again. It bounds lock waits only, never how
// long a migration runs. Set after the advisory lock, so a second migrator
// still queues behind the first instead of failing.
const MIGRATION_LOCK_TIMEOUT = "5s";

export async function runMigrations() {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to run migrations.");
  }

  console.log(`Starting database migrations from "${migrationsFolder}".`);
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    options: `-c timezone=${MIGRATION_TIME_ZONE}`,
  });

  try {
    const client = await pool.connect();

    try {
      console.log("Acquiring migrations advisory lock.");
      await client.query("SELECT pg_advisory_lock($1)", [
        MIGRATIONS_ADVISORY_LOCK_ID,
      ]);
      await client.query(`SET lock_timeout = '${MIGRATION_LOCK_TIMEOUT}'`);

      console.log("Applying Drizzle migrations.");
      const db = drizzle(client);
      await migrate(db, { migrationsFolder });
      console.log("Database migrations applied successfully.");
    } finally {
      try {
        console.log("Releasing migrations advisory lock.");
        await client.query("SELECT pg_advisory_unlock($1)", [
          MIGRATIONS_ADVISORY_LOCK_ID,
        ]);
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === scriptFile) {
  try {
    await runMigrations();
  } catch (error) {
    console.error("Failed to apply database migrations.", error);
    process.exitCode = 1;
  }
}
