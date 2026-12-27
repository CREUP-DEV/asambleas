import { request } from "node:https";
import { createServer, connect, type AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { lookupIntranetRole } from "../utils/members/intranet";
import { takeRefusedRequests } from "./networkGuard";

// Every host here ends in .invalid, which no DNS resolves: a broken guard
// fails these tests without reaching anybody either.

const failure = (start: () => NodeJS.EventEmitter) =>
  new Promise<Error>((resolve) => start().once("error", resolve));

describe("the network guard of the tests", () => {
  it("leaves the outside services without configuration, whatever .env says", async () => {
    await import("dotenv/config");
    for (const [name, value] of Object.entries(process.env)) {
      if (
        /^NUXT_(INTRANET_API|ROLE_API|SMTP_(HOST|USER|PASS))|^NUXT_DRIVE_(CLIENT|REFRESH|SHARED)/.test(
          name,
        )
      ) {
        expect(value, name).toBe("");
      }
    }
    expect(process.env.NUXT_INTRANET_API_TOKEN).toBe("");
  });

  it("refuses fetch, and says so even when the caller swallows it", async () => {
    vi.stubEnv("NUXT_INTRANET_API_URL", "https://intranet.invalid/api");
    vi.stubEnv("NUXT_INTRANET_API_TOKEN", "token");
    const answer = await lookupIntranetRole({
      email: "someone@example.test",
      googleSub: null,
    });
    expect(answer).toMatchObject({ outcome: "failed", reason: "network" });
    expect(takeRefusedRequests()).toEqual(["intranet.invalid"]);
  });

  it("refuses again once a stub of fetch is taken back", async () => {
    vi.stubGlobal("fetch", async () => new Response("ok"));
    expect((await fetch("https://intranet.invalid")).status).toBe(200);
    vi.unstubAllGlobals();
    await expect(fetch("https://intranet.invalid")).rejects.toThrow(
      /intranet\.invalid/,
    );
    expect(takeRefusedRequests()).toEqual(["intranet.invalid"]);
  });

  it("refuses sockets and node:https to other machines", async () => {
    const errors = [
      await failure(() => connect(587, "smtp.invalid")),
      await failure(() => connect({ port: 587, host: "smtp.invalid" })),
      await failure(() => request("https://drive.invalid/upload").end()),
    ];
    for (const error of errors) expect(error.message).toMatch(/A test tried/);
    expect(takeRefusedRequests()).toEqual([
      "smtp.invalid",
      "smtp.invalid",
      "drive.invalid",
    ]);
  });

  it("lets a test talk to this machine", async () => {
    const server = createServer((socket) => socket.end("hola"));
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    const text = await new Promise<string>((resolve) => {
      connect(port, "127.0.0.1").on("data", (data) => resolve(String(data)));
    });
    server.close();
    expect(text).toBe("hola");
    expect(takeRefusedRequests()).toEqual([]);
  });
});
