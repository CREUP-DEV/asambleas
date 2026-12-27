import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig(({ mode }) => {
  // The suites on a real database (`*.db.test.ts`) run only with DB_TEST set,
  // or in `--mode db` (`pnpm test:db`, which also narrows the run to them).
  // Then a scratch database is made, migrated and seeded before they start
  // and dropped after (server/testing/dbGlobalSetup.ts), and each file reads
  // it as DATABASE_URL (server/testing/dbEnv.ts). One file at a time: they
  // share that database, and some read what every assembly holds.
  const dbMode = mode === "db";
  const dbTest = dbMode || ["1", "true"].includes(process.env.DB_TEST ?? "");
  return {
    resolve: {
      // Nuxt's aliases, for modules that are not imported by relative path.
      alias: [
        { find: /^~~\//, replacement: `${root}` },
        { find: /^~\//, replacement: `${root}app/` },
      ],
    },
    test: {
      include: dbMode
        ? ["server/**/*.db.test.ts"]
        : ["shared/**/*.test.ts", "server/**/*.test.ts", "app/**/*.test.ts"],
      environment: "node",
      // No test reaches a real service: the .env of development names the
      // production Intranet (server/testing/networkGuard.ts).
      setupFiles: ["server/testing/networkGuard.ts"],
      ...(dbTest && {
        env: { DB_TEST: "1" },
        globalSetup: ["server/testing/dbGlobalSetup.ts"],
        setupFiles: [
          "server/testing/networkGuard.ts",
          "server/testing/dbEnv.ts",
        ],
        fileParallelism: false,
      }),
      // A test's timeout catches one that hangs, never a slow one: pnpm verify
      // runs the tests while it type-checks and lints, and deploy.sh builds the
      // image beside it, which slows CPU-bound tests (pdfmake layouts in this
      // process, the engine's properties, files read by the audit checks)
      // several times over Vitest's 5 s default. Tests that start processes
      // set their own (server/testing/docx.ts, server/testing/pdfRender.ts).
      // Hooks get the same instead of Vitest's 10 s: securityRules.test.ts
      // loads nuxt.config.ts in its beforeAll, some 1-2 s alone.
      testTimeout: 30_000,
      hookTimeout: 30_000,
      // Before each test, every `vi.stubEnv` is taken back and every
      // `vi.spyOn` restored (ARQ-45): a suite stubs an env in beforeEach (or
      // in the test), never in beforeAll or at the top, where the first
      // test would already find it gone.
      unstubEnvs: true,
      restoreMocks: true,
    },
  };
});
