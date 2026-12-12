import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { createEvent } from "h3";
import { applyJsonEtag, jsonEtagOf, markJsonEtag } from "./jsonEtag";

function fakeEvent(options: { method?: string; ifNoneMatch?: string } = {}) {
  const req = new IncomingMessage(new Socket());
  req.method = options.method ?? "GET";
  req.url = "/api/assemblies/a/documents/d";
  if (options.ifNoneMatch) req.headers["if-none-match"] = options.ifNoneMatch;
  return createEvent(req, new ServerResponse(req));
}

const dto = { id: "d1", title: "RRI", at: new Date("2026-12-12T10:00:00Z") };
const json = JSON.stringify(dto);

describe("applyJsonEtag (REC-12)", () => {
  it("leaves an answer alone unless the handler asked for it", () => {
    const event = fakeEvent();
    const response = { body: dto };
    applyJsonEtag(event, response);
    expect(response.body).toBe(dto);
    expect(event.node.res.getHeader("etag")).toBeUndefined();
  });

  it("sends the JSON once serialized, with a weak tag kept privately", () => {
    const event = fakeEvent();
    markJsonEtag(event);
    const response: { body: unknown } = { body: dto };
    applyJsonEtag(event, response);
    expect(response.body).toBe(json);
    expect(event.node.res.getHeader("etag")).toBe(jsonEtagOf(json));
    expect(String(event.node.res.getHeader("etag"))).toMatch(/^W\/"/);
    expect(event.node.res.getHeader("cache-control")).toBe("private, no-cache");
    expect(event.node.res.getHeader("content-type")).toBe("application/json");
    expect(event.node.res.statusCode).toBe(200);
  });

  it("answers 304 with no body when the browser holds the same answer", () => {
    const event = fakeEvent({ ifNoneMatch: jsonEtagOf(json) });
    markJsonEtag(event);
    const response: { body: unknown } = { body: dto };
    applyJsonEtag(event, response);
    expect(response.body).toBeNull();
    expect(event.node.res.statusCode).toBe(304);
    expect(event.node.res.getHeader("etag")).toBe(jsonEtagOf(json));
  });

  it("sends the new answer when it changed", () => {
    const event = fakeEvent({ ifNoneMatch: jsonEtagOf("{}") });
    markJsonEtag(event);
    const response: { body: unknown } = { body: dto };
    applyJsonEtag(event, response);
    expect(response.body).toBe(json);
    expect(event.node.res.statusCode).toBe(200);
  });

  it("leaves errors, other statuses, files and headers set by the handler", () => {
    const cases: [ReturnType<typeof fakeEvent>, unknown][] = [];
    const error = fakeEvent();
    cases.push([error, new Error("boom")]);
    const created = fakeEvent();
    created.node.res.statusCode = 201;
    cases.push([created, dto]);
    const buffer = fakeEvent();
    cases.push([buffer, Buffer.from("pdf")]);
    const own = fakeEvent();
    own.node.res.setHeader("Cache-Control", "private, no-store");
    cases.push([own, dto]);
    const post = fakeEvent({ method: "POST" });
    cases.push([post, dto]);
    for (const [event, body] of cases) {
      markJsonEtag(event);
      const response = { body };
      applyJsonEtag(event, response);
      expect(response.body).toBe(body);
      expect(event.node.res.getHeader("etag")).toBeUndefined();
    }
  });
});
