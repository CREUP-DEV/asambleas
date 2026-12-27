import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Every top-level section of server/api runs behind its gate in
 * `serverHandlers` (nuxt.config.ts): `adminSection.ts` for the admin section,
 * `protectedSection.ts` (CSRF, same origin, `x-acting-user`, read-only while
 * impersonating where it says so) for every other one. A section missing
 * from that list would serve its mutations without those checks, and
 * nothing else would notice. `/api/auth` stays out on purpose (Google's
 * callback is a cross-origin POST), and so do `/api/health`, which the
 * container's probe reads with no session, and `/api/internal`, which the
 * Intranet calls with a service token: each of its handlers opens with
 * assertServiceToken.
 *
 * Behind `protectedSection.ts`, which checks no permission key, every handler
 * outside the admin and assemblies sections (each with its own test,
 * adminEndpoints.test.ts and assemblyEndpoints.test.ts) opens with the
 * request's actor: its first `await` inside `defineEventHandler` is
 * requireActor, before its own permission check.
 */

interface ServerHandler {
  route: string;
  middleware?: boolean;
  handler: string;
}

const UNGATED = new Set(["auth", "health", "internal"]);

const OPENERS = ["requireActor("];

/**
 * DELETE /api/me/impersonation opens with the signed-in account itself
 * (getAuthUserWithRole): it ends the impersonation the actor would stand
 * for, so it never resolves that actor.
 */
const OWN_OPENERS: Record<string, string> = {
  [join("me", "impersonation.delete.ts")]: "getAuthUserWithRole(",
};

const root = fileURLToPath(new URL("../..", import.meta.url));
const apiDir = join(root, "server", "api");

let handlers: ServerHandler[] = [];

beforeAll(async () => {
  vi.stubGlobal("defineNuxtConfig", (config: unknown) => config);
  // By a computed path, so the server type-check does not pull in
  // nuxt.config.ts (its `defineNuxtConfig` is only declared for the node one).
  const configPath = join(root, "nuxt.config.ts");
  const config = (await import(/* @vite-ignore */ configPath)).default as {
    serverHandlers: ServerHandler[];
  };
  vi.unstubAllGlobals();
  handlers = config.serverHandlers;
});

/** `/api/<name>` of each top-level entry: a folder, or a file without its method. */
function sections(): string[] {
  const names = readdirSync(apiDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() ||
        (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")),
    )
    .map((entry) =>
      entry.isDirectory() ? entry.name : entry.name.split(".")[0]!,
    );
  return [...new Set(names)].sort();
}

function handlerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return handlerFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });
}

/** The code of the first `await` inside defineEventHandler, or null. */
function firstAwait(source: string): string | null {
  const start = source.indexOf("defineEventHandler(");
  if (start === -1) return null;
  const match = /\bawait\s+([^;]*)/.exec(source.slice(start));
  return match ? match[1]!.trim() : null;
}

/** The handlers of the sections behind protectedSection.ts but assemblies. */
function protectedFiles(): string[] {
  return handlerFiles(apiDir).filter((file) => {
    const top = relative(apiDir, file).split(/[\\/]/)[0]!.split(".")[0]!;
    return !UNGATED.has(top) && top !== "admin" && top !== "assemblies";
  });
}

describe("API sections", () => {
  it("are all found", () => {
    // 10 on 2026-12-07: a wrong path must not pass with nothing checked.
    expect(sections().length).toBeGreaterThanOrEqual(10);
  });

  it.each(sections().filter((name) => !UNGATED.has(name)))(
    "/api/%s runs behind its gate",
    (name) => {
      const route = `/api/${name}`;
      const gates = handlers.filter((entry) => entry.route === route);
      expect(gates, `${route} is not in serverHandlers`).toHaveLength(1);
      expect(gates[0]!.middleware).toBe(true);
      expect(gates[0]!.handler).toBe(
        name === "admin"
          ? "./server/handlers/adminSection.ts"
          : "./server/handlers/protectedSection.ts",
      );
    },
  );

  it("leaves only the auth callback, the health probe and the service calls ungated", () => {
    for (const name of UNGATED) {
      expect(handlers.some((entry) => entry.route === `/api/${name}`)).toBe(
        false,
      );
    }
    // A gate for a section that no longer exists is a typo of one that does.
    const known = new Set(sections().map((name) => `/api/${name}`));
    for (const entry of handlers) {
      expect(known.has(entry.route), `${entry.route} has no section`).toBe(
        true,
      );
    }
  });
});

describe("internal endpoints", () => {
  const files = handlerFiles(join(apiDir, "internal"));

  it.each(files.map((file) => [relative(apiDir, file), file]))(
    "%s opens with the service token",
    (_name, file) => {
      expect(readFileSync(file, "utf8")).toMatch(
        /defineEventHandler\(async \(event\) => \{\s*assertServiceToken\(event\);/,
      );
    },
  );
});

describe("protected endpoints outside the assemblies", () => {
  const files = protectedFiles();

  it("are all found", () => {
    // 21 on 2026-12-07: a wrong path must not pass with nothing checked.
    expect(files.length).toBeGreaterThanOrEqual(21);
  });

  it.each(files.map((file) => [relative(apiDir, file), file]))(
    "%s opens with the actor",
    (name, file) => {
      const awaited = firstAwait(readFileSync(file, "utf8"));
      expect(awaited, "no await inside defineEventHandler").not.toBeNull();
      const openers = OWN_OPENERS[name] ? [OWN_OPENERS[name]] : OPENERS;
      expect(
        openers.some((opener) => awaited!.startsWith(opener)),
        `first await is «${awaited}»`,
      ).toBe(true);
    },
  );
});
