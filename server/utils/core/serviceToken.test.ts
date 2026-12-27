import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { createEvent } from "h3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertServiceToken } from "./serviceToken";

const TOKEN = "service-token-service-token-service-token";

function eventWith(authorization?: string) {
  const req = new IncomingMessage(new Socket());
  if (authorization !== undefined) req.headers.authorization = authorization;
  return createEvent(req, new ServerResponse(req));
}

beforeEach(() => vi.stubEnv("SESSION_REVOKE_TOKEN", TOKEN));
afterEach(() => vi.unstubAllEnvs());

describe("assertServiceToken", () => {
  it("lets the right token through", () => {
    expect(() =>
      assertServiceToken(eventWith(`Bearer ${TOKEN}`)),
    ).not.toThrow();
  });

  it.each([
    ["no header", undefined],
    ["another token", `Bearer ${TOKEN}x`],
    ["another scheme", `Basic ${TOKEN}`],
    ["the token alone", TOKEN],
    ["an empty token", "Bearer "],
  ])("answers 401 to %s", (_label, header) => {
    expect(() => assertServiceToken(eventWith(header))).toThrow(
      expect.objectContaining({ statusCode: 401 }),
    );
  });

  it.each([
    ["unset", undefined],
    ["blank", "  "],
    ["short", "short-token"],
  ])("stays closed (503) while the token is %s", (_label, value) => {
    vi.stubEnv("SESSION_REVOKE_TOKEN", value);
    expect(() =>
      assertServiceToken(eventWith(`Bearer ${value ?? ""}`)),
    ).toThrow(expect.objectContaining({ statusCode: 503 }));
  });
});
