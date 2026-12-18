// Vitest's setupFile with DB_TEST set (vitest.config.ts): points every test
// file at the scratch database ./dbGlobalSetup.ts made, before the file
// imports server/db, whose `dotenv/config` never overrides a variable already
// set. Without it the suites would read the development database in .env.
// The type of `inject("testDatabaseUrl")` is declared in ./dbGlobalSetup.ts.
import { inject } from "vitest";

process.env.DATABASE_URL = inject("testDatabaseUrl");
