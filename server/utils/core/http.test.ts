import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createEvent } from "h3";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { Readable } from "node:stream";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod/v4";
import {
  fail,
  httpError,
  notFound,
  parseWith,
  readBodyWith,
  readQueryWith,
  sendReadStream,
} from "./http";
import type { StandardSchemaV1 } from "./standardSchema";

const thrown = async (run: () => unknown) => {
  try {
    await run();
  } catch (error) {
    return error as { statusCode?: number; message?: string; data?: unknown };
  }
  return null;
};

/** An h3 event for a request with this body (raw text) and URL. */
function event(body: string | null, url = "/") {
  const req = new IncomingMessage(new Socket());
  req.method = "POST";
  req.url = url;
  req.headers["content-type"] = "application/json";
  if (body !== null) {
    req.headers["content-length"] = String(Buffer.byteLength(body));
    req.push(body);
  }
  req.push(null);
  return createEvent(req, new ServerResponse(req));
}

const schema = z.object({ name: z.string(), note: z.string().optional() });
const optional = z.object({ note: z.string().optional() });

describe("fail and notFound", () => {
  it("throw the status, the message and only a data that is there", async () => {
    expect(await thrown(() => fail(409, "Choca"))).toMatchObject({
      statusCode: 409,
      message: "Choca",
      data: undefined,
    });
    expect(
      await thrown(() => fail(422, "No", { messageKey: "a.b" })),
    ).toMatchObject({ statusCode: 422, data: { messageKey: "a.b" } });
    expect(
      await thrown(() => notFound("No está", { reason: "seating_not_found" })),
    ).toMatchObject({
      statusCode: 404,
      message: "No está",
      data: { reason: "seating_not_found" },
    });
  });

  it("take only a reason of the catalog (checked by typecheck)", async () => {
    expect(
      await thrown(() =>
        // @ts-expect-error: not a code of shared/constants/errorReasons.ts.
        fail(409, "Choca", { reason: "seating_gone" }),
      ),
    ).toMatchObject({ data: { reason: "seating_gone" } });
    const reason: string = "stale_write";
    expect(
      await thrown(() =>
        // @ts-expect-error: any string is not a code either.
        fail(409, "Choca", { reason }),
      ),
    ).toMatchObject({ data: { reason } });
  });
});

describe("httpError", () => {
  it("builds what fail throws, without throwing it", () => {
    const error = httpError(422, "Vacío", { reason: "docx_empty" });
    expect(error).toMatchObject({
      statusCode: 422,
      message: "Vacío",
      data: { reason: "docx_empty" },
    });
    expect(httpError(409, "Choca").data).toBeUndefined();
  });
});

describe("parseWith", () => {
  it("answers 400 «Datos no válidos» with each issue's path and message", async () => {
    const error = await thrown(() => parseWith(schema, { name: 3 }));
    expect(error).toMatchObject({
      statusCode: 400,
      message: "Datos no válidos",
    });
    const { issues } = error!.data as { issues: { path: string }[] };
    expect(issues).toEqual([{ path: "name", message: expect.any(String) }]);
  });

  it("answers the caller's own text and data, without issues", async () => {
    expect(
      await thrown(() =>
        parseWith(schema, {}, { message: "Miembro no válido" }),
      ),
    ).toMatchObject({
      statusCode: 400,
      message: "Miembro no válido",
      data: undefined,
    });
    expect(
      await thrown(() =>
        parseWith(schema, {}, { message: "Motivo", data: { messageKey: "k" } }),
      ),
    ).toMatchObject({ message: "Motivo", data: { messageKey: "k" } });
  });

  it("returns the parsed value", () => {
    expect(parseWith(schema, { name: "a" })).toEqual({ name: "a" });
  });

  it("keeps zod's output type, not its input", () => {
    const counted = z.object({
      items: z.array(z.string()).transform((items) => items.length),
    });
    const parsed = parseWith(counted, { items: ["a", "b"] });
    expectTypeOf(parsed).toEqualTypeOf<{ items: number }>();
    expect(parsed).toEqual({ items: 2 });
  });

  it("lists nested paths with dots, as zod's own did", async () => {
    const nested = z.object({ items: z.array(z.object({ name: z.string() })) });
    const value = { items: [{ name: "a" }, { name: 3 }] };
    const error = await thrown(() => parseWith(nested, value));
    expect(error!.data).toEqual({
      issues: [
        {
          path: "items.1.name",
          message: nested.safeParse(value).error!.issues[0]!.message,
        },
      ],
    });
  });

  it("reads any Standard Schema, path segments given as `{ key }` too", async () => {
    const standard: StandardSchemaV1<unknown, { id: string }> = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: (value) =>
          typeof value === "string"
            ? { value: { id: value } }
            : {
                issues: [
                  { message: "Falta", path: [{ key: "list" }, 0, "id"] },
                  { message: "Sin ruta" },
                ],
              },
      },
    };
    const parsed = parseWith(standard, "x");
    expectTypeOf(parsed).toEqualTypeOf<{ id: string }>();
    expect(parsed).toEqual({ id: "x" });
    const error = await thrown(() => parseWith(standard, 1));
    expect(error!.data).toEqual({
      issues: [
        { path: "list.0.id", message: "Falta" },
        { path: "", message: "Sin ruta" },
      ],
    });
  });

  it("refuses a schema that validates asynchronously, without an unhandled rejection", () => {
    const later = z.string().refine(async (value) => value === "a");
    expect(() => parseWith(later, "a")).toThrow(TypeError);
    const query = z.object({ a: later });
    expect(() => readQueryWith(event(null, "/?a=a"), query)).toThrow(TypeError);
  });

  it("logs the error of a check that threw, which zod retries asynchronously", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const broken = z.string().transform(() => {
        throw new RangeError("Broken transform");
      });
      expect(() => parseWith(broken, "a")).toThrow(TypeError);
      await vi.waitFor(() => expect(logged).toHaveBeenCalled());
      const line = JSON.parse(String(logged.mock.calls[0]![0]));
      expect(line).toMatchObject({
        scope: "http.schema",
        error: { name: "RangeError", message: "Broken transform" },
      });
    } finally {
      logged.mockRestore();
    }
  });
});

describe("readBodyWith", () => {
  it("reads and validates a JSON body", async () => {
    await expect(readBodyWith(event('{"name":"a"}'), schema)).resolves.toEqual({
      name: "a",
    });
  });

  it("answers 400 to a body that is not JSON", async () => {
    expect(
      await thrown(() => readBodyWith(event("{nope"), schema)),
    ).toMatchObject({
      statusCode: 400,
      message: "Cuerpo de la petición no válido",
    });
  });

  it("awaits a schema that validates asynchronously", async () => {
    const named = z.object({
      name: z.string().refine(async (name) => name !== "taken"),
    });
    await expect(readBodyWith(event('{"name":"a"}'), named)).resolves.toEqual({
      name: "a",
    });
    expect(
      await thrown(() => readBodyWith(event('{"name":"taken"}'), named)),
    ).toMatchObject({
      statusCode: 400,
      message: "Datos no válidos",
      data: { issues: [{ path: "name", message: expect.any(String) }] },
    });
  });

  it("hands an empty body to the schema as it is, or as `empty`", async () => {
    expect(
      await thrown(() => readBodyWith(event(null), optional)),
    ).toMatchObject({ statusCode: 400, message: "Datos no válidos" });
    await expect(
      readBodyWith(event(null), optional, { empty: {} }),
    ).resolves.toEqual({});
    await expect(
      readBodyWith(event("null"), optional, { empty: {} }),
    ).resolves.toEqual({});
  });
});

describe("readQueryWith", () => {
  it("answers 400 «Parámetros no válidos» without issues", async () => {
    const query = z.object({ page: z.coerce.number().int().min(1) });
    expect(readQueryWith(event(null, "/?page=2"), query)).toEqual({ page: 2 });
    expect(
      await thrown(() => readQueryWith(event(null, "/?page=0"), query)),
    ).toMatchObject({
      statusCode: 400,
      message: "Parámetros no válidos",
      data: undefined,
    });
    expect(
      await thrown(() =>
        readQueryWith(event(null, "/?page=x"), query, {
          message: "Consulta no válida",
        }),
      ),
    ).toMatchObject({ message: "Consulta no válida" });
  });
});

// The private copies this module replaced (ARQ-4) must not come back: a
// domain module refuses through `fail` and `notFound` from here.
describe("server/utils/domain", () => {
  it("has no private fail or notFound", () => {
    const root = fileURLToPath(new URL("../domain", import.meta.url));
    const files = (readdirSync(root, { recursive: true }) as string[])
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .map((file) => join(root, file));
    expect(files.length).toBeGreaterThan(10);
    const copies = files.filter((file) =>
      /^\s*(export\s+)?function\s+(fail|notFound)\s*\(/m.test(
        readFileSync(file, "utf8"),
      ),
    );
    expect(copies.map((file) => relative(root, file))).toEqual([]);
  });
});

describe("sendReadStream", () => {
  it("destroys the stream when the response closes before it ends", () => {
    const req = new IncomingMessage(new Socket());
    const res = new ServerResponse(req);
    const event = createEvent(req, res);
    // Never ends on its own, like a long file the reader stops downloading.
    const stream = new Readable({ read() {} });
    void sendReadStream(event, stream);
    expect(stream.destroyed).toBe(false);
    res.emit("close");
    expect(stream.destroyed).toBe(true);
  });
});
