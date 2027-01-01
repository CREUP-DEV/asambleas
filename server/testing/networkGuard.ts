// Vitest's setupFile for every suite (vitest.config.ts): no test reaches a
// service outside this machine. The .env of development holds the production
// Intranet and its token, and `dotenv/config` (server/db) loads it into any
// file that imports the database, so a suite that forgot to stub them would
// call it for real.
//
// - The variables of the outside services are blank, not unset: dotenv never
//   overrides one already set, and `vi.unstubAllEnvs` goes back to blank.
// - `fetch` refuses everything; a suite that needs it stubs it.
// - Any other connection (SMTP, Drive, `node:https`) is refused at the socket
//   unless it stays on this machine or goes to the test database's host.
//
// A refused attempt also fails the test that made it, since the callers catch
// a network error and go on.
import { Socket } from "node:net";
import { afterEach } from "vitest";
import { databaseName, isScratchDatabase } from "./db";

const OUTSIDE_SERVICES = [
  "NUXT_INTRANET_API_URL",
  "NUXT_INTRANET_API_TOKEN",
  "NUXT_ROLE_API_URL",
  "NUXT_SMTP_HOST",
  "NUXT_SMTP_FROM_EMAIL",
  "NUXT_SMTP_USER",
  "NUXT_SMTP_PASS",
  "NUXT_DRIVE_CLIENT_ID",
  "NUXT_DRIVE_CLIENT_SECRET",
  "NUXT_DRIVE_REFRESH_TOKEN",
  "NUXT_DRIVE_SHARED_DRIVE_ID",
];
for (const name of OUTSIDE_SERVICES) process.env[name] = "";

/** Shared through globalThis: a test may load this module a second time. */
const KEY = Symbol.for("asambleas.networkGuard");
type Guarded = typeof globalThis & { [KEY]?: string[] };
const guarded = globalThis as Guarded;

/** The refused hosts since the last call, which forgets them. */
export function takeRefusedRequests(): string[] {
  return guarded[KEY]?.splice(0) ?? [];
}

function refuse(host: string): Error {
  guarded[KEY]!.push(host);
  return new Error(`A test tried to reach ${host}: stub it`);
}

function isAllowedHost(host: string): boolean {
  if (["localhost", "::1", "0.0.0.0"].includes(host)) return true;
  if (/^127\.\d+\.\d+\.\d+$/.test(host)) return true;
  const url = process.env.DATABASE_URL;
  return (
    url !== undefined &&
    isScratchDatabase(databaseName(url)) &&
    new URL(url).hostname === host
  );
}

/** The host of `socket.connect(...)`, or null for a pipe. */
function targetHost(args: unknown[]): string | null {
  // node:net passes its own calls as one already normalised array.
  const [first, second] = (
    Array.isArray(args[0]) ? args[0] : args
  ) as unknown[];
  if (typeof first === "object" && first !== null) {
    const { path, host } = first as { path?: string | null; host?: string };
    return path ? null : (host ?? "localhost");
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) return null;
  return typeof second === "string" ? second : "localhost";
}

if (!guarded[KEY]) {
  guarded[KEY] = [];

  globalThis.fetch = async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    throw refuse(URL.canParse(url) ? new URL(url).host : url);
  };

  const connect = Socket.prototype.connect as (...args: unknown[]) => Socket;
  Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
    const host = targetHost(args);
    if (host === null || isAllowedHost(host)) return connect.apply(this, args);
    // Defer destroy so tls.connect can finish setServername before the handle
    // is cleared on Node 24, without ever opening the underlying socket.
    const error = refuse(host);
    process.nextTick(() => this.destroy(error));
    return this;
  } as typeof Socket.prototype.connect;

  afterEach(() => {
    const hosts = takeRefusedRequests();
    if (hosts.length > 0) {
      throw new Error(
        `The test tried to reach ${[...new Set(hosts)].join(", ")}. Nothing left this machine; stub the call (server/testing/networkGuard.ts).`,
      );
    }
  });
}
