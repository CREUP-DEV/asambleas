import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  resolve: {
    // Nuxt's aliases, for modules that are not imported by relative path.
    alias: [
      { find: /^~~\//, replacement: `${root}` },
      { find: /^~\//, replacement: `${root}app/` },
    ],
  },
  test: {
    include: ["shared/**/*.test.ts", "server/**/*.test.ts", "app/**/*.test.ts"],
    environment: "node",
    // A test's timeout catches one that hangs, never a slow one: pnpm verify
    // runs the tests while it type-checks and lints, and deploy.sh builds the
    // image beside it, which slows CPU-bound tests (pdfmake layouts in this
    // process, the engine's properties, files read by the audit checks)
    // several times over Vitest's 5 s default. Tests that start processes
    // set their own (server/testing/docx.ts, server/testing/pdfRender.ts).
    testTimeout: 30_000,
  },
});
