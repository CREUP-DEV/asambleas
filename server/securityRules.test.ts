import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { defaultSecurityConfig } from "../node_modules/nuxt-security/dist/defaultConfig.mjs";
import { standardToSecurity } from "../node_modules/nuxt-security/dist/utils/headers.mjs";
import { defuReplaceArray } from "../node_modules/nuxt-security/dist/utils/merge.mjs";
import {
  DOCUMENT_IMAGE_MAX_BYTES,
  DOCX_MAX_BYTES,
  PDF_MAX_BYTES,
  UPLOAD_REQUEST_MARGIN_BYTES,
} from "~~/shared/constants/uploads";
import { amendmentDraftBodySchema } from "~~/shared/utils/schemas/amendment";

/**
 * The security options nuxt-security applies to each request, resolved from
 * nuxt.config.ts the way the module does it at runtime. There is no HTTP
 * harness in this repository (no @nuxt/test-utils), so this replays the
 * three steps the decision depends on and pins them to the library's source:
 *
 * 1. module install: the global options merged over `defaultSecurityConfig`;
 * 2. plugin `00-routeRules`: one entry per route rule whose plain `headers`
 *    name a security header, then `/**` from the global options, then one
 *    entry per route rule with `security`;
 * 3. `resolveSecurityRules`: every matching entry (radix3 `matchAll`, least
 *    specific first) reversed and merged with `defuReplaceArray`, so the most
 *    specific rule wins; `resolveSecurityRoute`: the rate limiter's bucket is
 *    the client IP plus the single rule radix3 `lookup` returns.
 *
 * If nuxt-security changes any of that, the source guard below fails and
 * this test must be re-derived.
 */

type Options = Record<string, unknown> & {
  enabled?: boolean;
  rateLimiter?: false | Record<string, unknown>;
  xssValidator?: false | Record<string, unknown>;
  requestSizeLimiter?: false | Record<string, unknown>;
};

interface Radix3 {
  createRouter: (options: { routes: Record<string, unknown> }) => {
    lookup: (path: string) => { name?: string } | null;
  };
  toRouteMatcher: (router: unknown) => {
    matchAll: (path: string) => Options[];
  };
}

interface XssModule {
  FilterXSS: new (options?: Record<string, unknown>) => {
    process: (value: string) => string;
  };
}

const root = fileURLToPath(new URL("..", import.meta.url));
const securityDir = realpathSync(join(root, "node_modules/nuxt-security"));
// radix3 and xss are nuxt-security's own dependencies, not hoisted.
const requireFromSecurity = createRequire(join(securityDir, "package.json"));
const radix3 = requireFromSecurity("radix3") as Radix3;
const { FilterXSS } = requireFromSecurity("xss") as XssModule;

function librarySource(relative: string): string {
  return readFileSync(join(securityDir, "dist", relative), "utf8");
}

let appSecurityOptions: Record<string, Options> = {};

function resolveRules(path: string): Options {
  const router = radix3.createRouter({
    routes: structuredClone(appSecurityOptions),
  });
  const matches = radix3.toRouteMatcher(router).matchAll(path);
  return defuReplaceArray({}, ...matches.reverse()) as Options;
}

function resolveBucket(path: string): string {
  const routes = Object.fromEntries(
    Object.keys(appSecurityOptions).map((name) => [name, { name }]),
  );
  return radix3.createRouter({ routes }).lookup(path)?.name ?? "";
}

beforeAll(async () => {
  vi.stubGlobal("defineNuxtConfig", (config: unknown) => config);
  // By a computed path, so the server type-check does not pull in
  // nuxt.config.ts (its `defineNuxtConfig` is only declared for the node one).
  const configPath = join(root, "nuxt.config.ts");
  const config = (await import(/* @vite-ignore */ configPath))
    .default as unknown as {
    security: Options;
    routeRules: Record<
      string,
      { headers?: Record<string, string>; security?: Options }
    >;
  };
  vi.unstubAllGlobals();

  // 1. module.mjs: `defuReplaceArray({ ...options, ...nuxt.options.security },
  //    defaultSecurityConfig(devServerUrl, strict))`, basicAuth moved out.
  const { basicAuth: _basicAuth, ...security } = defuReplaceArray(
    { ...config.security },
    defaultSecurityConfig("", Boolean(config.security.strict)),
  ) as Options;

  // 2. 00-routeRules.js. Its first loop gives a rule with plain `headers`
  // an entry of its own when one of them is a security header: that entry
  // would also become a rate limiter bucket (`resolveBucket`).
  appSecurityOptions = {};
  for (const [route, rule] of Object.entries(config.routeRules)) {
    const headers = standardToSecurity(rule.headers);
    if (headers) appSecurityOptions[route] = { headers };
  }
  appSecurityOptions["/**"] = defuReplaceArray(
    {},
    security,
    appSecurityOptions["/**"],
  ) as Options;
  for (const [route, rule] of Object.entries(config.routeRules)) {
    if (rule.security) {
      appSecurityOptions[route] = defuReplaceArray(
        {},
        JSON.parse(JSON.stringify(rule.security)),
        appSecurityOptions[route],
      ) as Options;
    }
  }
});

describe("nuxt-security resolution this test relies on", () => {
  it("still merges every matching rule, most specific first", () => {
    const context = librarySource("runtime/nitro/context/index.js");
    expect(context).toContain("matcher.matchAll(eventPathNoQuery)");
    expect(context).toContain("defuReplaceArray({}, ...matches.reverse())");
    expect(context).toContain("router.lookup(eventPathNoQuery)");
    expect(librarySource("utils/merge.mjs")).toContain("createDefu");
  });

  it("still builds one entry per rule over the global options", () => {
    const plugin = librarySource("runtime/nitro/plugins/00-routeRules.js");
    expect(plugin).toContain("standardToSecurity(headers2)");
    expect(plugin).toContain(
      "appSecurityOptions[route] = { headers: securityHeaders2 };",
    );
    expect(plugin).toContain('appSecurityOptions["/**"] = defuReplaceArray(');
    expect(plugin).toContain("appSecurityOptions[route] = defuReplaceArray(");
  });

  it("still keys the rate limiter on ip and rule, and skips it when false", () => {
    const limiter = librarySource("runtime/server/middleware/rateLimiter.js");
    expect(limiter).toContain("if (rules.enabled && rules.rateLimiter)");
    expect(limiter).toContain("const url = ip + route;");
    const xss = librarySource("runtime/server/middleware/xssValidator.js");
    expect(xss).toContain("if (rules.enabled && rules.xssValidator)");
  });
});

// A PDF upload's request limit in nuxt.config.ts: PDF_MAX_BYTES plus the
// margin.
const PDF_UPLOAD_LIMIT = PDF_MAX_BYTES + UPLOAD_REQUEST_MARGIN_BYTES;

const ROOM_PATHS = [
  "/api/assemblies",
  "/api/assemblies/80-ago",
  "/api/assemblies/80-ago/live",
  "/api/assemblies/80-ago/agenda",
  "/api/assemblies/80-ago/documents/res-4",
  "/api/assemblies/80-ago/documents/res-4/reading",
  "/api/assemblies/80-ago/documents/res-4/amendments",
  "/api/assemblies/80-ago/documents/res-4/amendments/abc/position",
  "/api/assemblies/80-ago/headcounts",
  "/api/assemblies/80-ago/speakers",
  "/api/assemblies/80-ago/seating",
  "/api/assemblies/80-ago/seating/assignments",
  "/api/assemblies/80-ago/package/status",
  "/api/assemblies/80-ago/package/options",
  "/api/exports/0b9e/status",
  "/api/exports/0b9e/download",
  "/api/me",
  "/api/me/work",
  "/api/me/activity",
  "/api/me/notices",
  "/api/me/notices/seen",
];

const LIMITED_PATHS = [
  "/",
  "/login",
  "/asambleas/80-ago",
  "/en/asambleas/80-ago",
  "/api/auth/get-session",
  "/api/auth/callback/google",
  "/api/members",
  "/api/members/sync",
];

const UPLOAD_RULES: Record<string, string> = {
  "/api/assemblies/80-ago/documents/res-4/import":
    "/api/assemblies/*/documents/*/import",
  "/api/assemblies/80-ago/documents/res-4/file":
    "/api/assemblies/*/documents/*/file",
  "/api/assemblies/80-ago/documents/res-4/images":
    "/api/assemblies/*/documents/*/images",
  "/api/assemblies/80-ago/convocation": "/api/assemblies/*/convocation",
  "/api/assemblies/80-ago/agreements-record/signing/signed":
    "/api/assemblies/*/agreements-record/signing/signed",
  "/api/assemblies/80-ago/documents/res-4/signing/signed":
    "/api/assemblies/*/documents/*/signing/signed",
};

const EXPORT_RULES: Record<string, string> = {
  "/api/assemblies/80-ago/export": "/api/assemblies/*/export",
  "/api/assemblies/80-ago/documents/res-4/export":
    "/api/assemblies/*/documents/*/export",
  "/api/assemblies/80-ago/package": "/api/assemblies/*/package",
  "/api/assemblies/80-ago/agreements-record/signing":
    "/api/assemblies/*/agreements-record/signing",
  "/api/assemblies/80-ago/documents/res-4/signing":
    "/api/assemblies/*/documents/*/signing",
};

const PACKAGE_DOWNLOAD_RULES: Record<string, string> = {
  "/api/assemblies/80-ago/package/download":
    "/api/assemblies/*/package/download",
  "/api/assemblies/xk3j8q2m1n0p9o8i7u6y5t4r/package/download":
    "/api/assemblies/*/package/download",
};

const SEATING_IMAGE_RULES: Record<string, string> = {
  "/api/assemblies/80-ago/seating/images/photo-a1b2c3d4e5f6g7h8i9j0k1l2-9f2c.webp":
    "/api/assemblies/*/seating/images/*",
  "/api/assemblies/xk3j8q2m1n0p9o8i7u6y5t4r/seating/images/logo-a1b2c3d4e5f6g7h8i9j0k1l2-3f2a.webp":
    "/api/assemblies/*/seating/images/*",
};

const AVATAR_IMAGE_RULES: Record<string, string> = {
  "/api/uploads/avatars/AbCdEfGhIjKlMnOpQrStUvWxYz012345-0123456789abcdef.webp":
    "/api/uploads/avatars/*",
};

const PDF_FILE_RULES: Record<string, string> = {
  "/api/uploads/documents/0f8c3e2a-5b1d-4c7e-9a6f-2d4b8e1c7a90.pdf":
    "/api/uploads/documents/*",
  "/api/uploads/convocations/0f8c3e2a-5b1d-4c7e-9a6f-2d4b8e1c7a90.pdf":
    "/api/uploads/convocations/*",
  // The signed PDFs (FIR-8).
  "/api/uploads/agreements/0f8c3e2a-5b1d-4c7e-9a6f-2d4b8e1c7a90.pdf":
    "/api/uploads/agreements/*",
};

const SEATING_SYNC_RULES: Record<string, string> = {
  "/api/assemblies/80-ago/seating/sync": "/api/assemblies/*/seating/sync",
  "/api/assemblies/xk3j8q2m1n0p9o8i7u6y5t4r/seating/sync":
    "/api/assemblies/*/seating/sync",
};

const DRIVE_RULES: Record<string, string> = {
  "/api/assemblies/80-ago/drive": "/api/assemblies/*/drive",
  "/api/assemblies/80-ago/drive/folder": "/api/assemblies/*/drive/folder",
  "/api/assemblies/80-ago/drive/preview": "/api/assemblies/*/drive/preview",
  "/api/assemblies/xk3j8q2m1n0p9o8i7u6y5t4r/drive/sync":
    "/api/assemblies/*/drive/sync",
};

describe("rate limiter", () => {
  it.each(ROOM_PATHS)("is off for the room's API: %s", (path) => {
    const rules = resolveRules(path);
    expect(rules.enabled).toBe(true);
    expect(rules.rateLimiter).toBe(false);
  });

  it.each(LIMITED_PATHS)("stays on, in the global bucket: %s", (path) => {
    const rules = resolveRules(path);
    expect(rules.enabled).toBe(true);
    expect(rules.rateLimiter).toMatchObject({
      tokensPerInterval: 12000,
      interval: 300000,
    });
    expect(resolveBucket(path)).toBe("/**");
  });

  it.each(Object.entries(UPLOAD_RULES))(
    "gives uploads a bucket of their own: %s",
    (path, rule) => {
      expect(resolveRules(path).rateLimiter).toMatchObject({
        tokensPerInterval: 300,
        interval: 300_000,
        driver: { name: "lruCache" },
        throwError: true,
      });
      expect(resolveBucket(path)).toBe(rule);
    },
  );

  it.each(Object.entries(EXPORT_RULES))(
    "gives export requests a bucket of their own: %s",
    (path, rule) => {
      expect(resolveRules(path).rateLimiter).toMatchObject({
        tokensPerInterval: 1000,
        interval: 300_000,
        driver: { name: "lruCache" },
      });
      expect(resolveBucket(path)).toBe(rule);
    },
  );

  it.each(Object.entries(PACKAGE_DOWNLOAD_RULES))(
    "gives documentation package downloads a bucket of their own: %s",
    (path, rule) => {
      expect(resolveRules(path).rateLimiter).toMatchObject({
        tokensPerInterval: 600,
        interval: 300_000,
        driver: { name: "lruCache" },
      });
      expect(resolveBucket(path)).toBe(rule);
    },
  );

  it.each(Object.entries(SEATING_IMAGE_RULES))(
    "gives the room's images a bucket of their own: %s",
    (path, rule) => {
      expect(resolveRules(path).rateLimiter).toMatchObject({
        tokensPerInterval: 10_000,
        interval: 300_000,
        driver: { name: "lruCache" },
      });
      expect(resolveBucket(path)).toBe(rule);
    },
  );

  it.each(Object.entries(AVATAR_IMAGE_RULES))(
    "gives the accounts' stored photos a bucket of their own: %s",
    (path, rule) => {
      expect(resolveRules(path).rateLimiter).toMatchObject({
        tokensPerInterval: 10_000,
        interval: 300_000,
        driver: { name: "lruCache" },
      });
      expect(resolveBucket(path)).toBe(rule);
    },
  );

  it.each(Object.entries(PDF_FILE_RULES))(
    "gives the PDFs, read in parts by the whole room, a bucket of their own: %s",
    (path, rule) => {
      expect(resolveRules(path).rateLimiter).toMatchObject({
        tokensPerInterval: 20_000,
        interval: 300_000,
        driver: { name: "lruCache" },
      });
      expect(resolveBucket(path)).toBe(rule);
    },
  );

  it.each(Object.entries(SEATING_SYNC_RULES))(
    "gives the room's sync, which calls the Intranet, a bucket of its own: %s",
    (path, rule) => {
      expect(resolveRules(path).rateLimiter).toMatchObject({
        tokensPerInterval: 60,
        interval: 300_000,
        driver: { name: "lruCache" },
      });
      expect(resolveBucket(path)).toBe(rule);
    },
  );

  it.each(Object.entries(DRIVE_RULES))(
    "gives the copy in Drive, which calls Google, a bucket of its own: %s",
    (path, rule) => {
      expect(resolveRules(path).rateLimiter).toMatchObject({
        tokensPerInterval: 120,
        interval: 300_000,
        driver: { name: "lruCache" },
      });
      expect(resolveBucket(path)).toBe(rule);
    },
  );
});

describe("request size limits", () => {
  it("keep the assembly API's own limits", () => {
    expect(
      resolveRules("/api/assemblies/80-ago/documents/res-4").requestSizeLimiter,
    ).toMatchObject({
      maxRequestSizeInBytes: 6_000_000,
      maxUploadFileRequestInBytes: 8_000_000,
    });
  });

  it("keep each upload's own limit", () => {
    const limit = (path: string) =>
      (resolveRules(path).requestSizeLimiter as Record<string, number>)
        .maxUploadFileRequestInBytes;
    expect(limit("/api/assemblies/80-ago/documents/res-4/file")).toBe(
      PDF_UPLOAD_LIMIT,
    );
    expect(limit("/api/assemblies/80-ago/documents/res-4/import")).toBe(
      DOCX_MAX_BYTES + UPLOAD_REQUEST_MARGIN_BYTES,
    );
    expect(limit("/api/assemblies/80-ago/convocation")).toBe(PDF_UPLOAD_LIMIT);
    expect(
      limit("/api/assemblies/80-ago/agreements-record/signing/signed"),
    ).toBe(PDF_UPLOAD_LIMIT);
    expect(limit("/api/assemblies/80-ago/documents/res-4/signing/signed")).toBe(
      PDF_UPLOAD_LIMIT,
    );
    // A rule that only sets a rate limiter inherits the size limits.
    expect(limit("/api/assemblies/80-ago/export")).toBe(8_000_000);
  });

  it("let an image up to its limit reach the handler, which says the figure", () => {
    const rules = resolveRules("/api/assemblies/80-ago/documents/res-4/images")
      .requestSizeLimiter as Record<string, number>;
    expect(rules.maxRequestSizeInBytes).toBe(6_000_000);
    // readUploadedFile refuses a body declared over the limit plus 64 KiB
    // with its own 413; the module's 413 must only come after that.
    expect(rules.maxUploadFileRequestInBytes).toBeGreaterThan(
      DOCUMENT_IMAGE_MAX_BYTES + 64 * 1024,
    );
  });
});

/**
 * Every handler that reads an upload, found in server/api by its call to
 * `readUploadedFile`, with the route Nitro gives its file and the limit it
 * passes. Read from the source, so a new upload without a rule of its own
 * (FIR-1: the signed document went to the assembly API's 8 MB) fails here.
 */
interface UploadHandler {
  file: string;
  pattern: string;
  path: string;
  maxBytes: number;
}

const METHOD_SUFFIX = /\.(get|post|put|patch|delete|head|options)$/;
// A sample value per route parameter, for the path the rules resolve.
const PARAM_SAMPLES: Record<string, string> = {
  assembly: "80-ago",
  document: "res-4",
};

function sourceFiles(dir: string): string[] {
  return (readdirSync(join(root, dir), { recursive: true }) as string[])
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
}

/** `20 * 1024 * 1024`, `16_000_000`: a plain sum of products, or null. */
function evaluateSize(expression: string): number | null {
  if (!/^[\d_\s*+]+$/.test(expression)) return null;
  return expression
    .split("+")
    .map((term) =>
      term
        .split("*")
        .map((factor) => Number(factor.trim().replaceAll("_", "")))
        .reduce((a, b) => a * b, 1),
    )
    .reduce((a, b) => a + b, 0);
}

/** The value of every `const NAME = <size>;` in a source text. */
function sizeConstants(source: string): Map<string, number> {
  const found = new Map<string, number>();
  for (const match of source.matchAll(
    /^(?:export )?const (\w+)\s*=\s*([^;]+);/gm,
  )) {
    const value = evaluateSize(match[2]!);
    if (value !== null) found.set(match[1]!, value);
  }
  return found;
}

/** Every `export const NAME = <size>;` in server/ and shared/, by name. */
function exportedSizes(): Map<string, number[]> {
  const exported = new Map<string, number[]>();
  for (const dir of ["server", "shared"]) {
    for (const file of sourceFiles(dir)) {
      const source = readFileSync(join(root, dir, file), "utf8");
      for (const [name, value] of sizeConstants(source)) {
        if (!source.includes(`export const ${name}`)) continue;
        exported.set(name, [...(exported.get(name) ?? []), value]);
      }
    }
  }
  return exported;
}

/** The one value of an exported size; throws if it is missing or ambiguous. */
function exportedSize(name: string): number {
  const values = new Set(exportedSizes().get(name));
  if (values.size !== 1) {
    throw new Error(`${name} has ${values.size} exported values`);
  }
  return [...values][0]!;
}

function uploadHandlers(): UploadHandler[] {
  // The limits the handlers import, from the server and shared code.
  const exported = exportedSizes();

  const handlers: UploadHandler[] = [];
  for (const file of sourceFiles("server/api")) {
    const source = readFileSync(join(root, "server/api", file), "utf8");
    const calls = source.split("readUploadedFile(").length - 1;
    if (calls === 0) continue;
    const limits = [
      ...source.matchAll(/readUploadedFile\(\s*[^,()]+,\s*([^,]+?)\s*,/g),
    ].map((match) => match[1]!);
    if (limits.length !== calls) {
      throw new Error(`${file}: a readUploadedFile call this test cannot read`);
    }

    const segments = file.replace(/\.ts$/, "").replace(METHOD_SUFFIX, "");
    const parts = segments.split("/");
    if (parts.at(-1) === "index") parts.pop();
    const pattern: string[] = [];
    const path: string[] = [];
    for (const part of parts) {
      const param = /^\[(\w+)\]$/.exec(part)?.[1];
      if (part.includes("[") && !param) {
        throw new Error(`${file}: a route segment this test cannot read`);
      }
      pattern.push(param ? "*" : part);
      path.push(param ? (PARAM_SAMPLES[param] ?? "x1") : part);
    }

    for (const limit of limits) {
      const local = sizeConstants(source).get(limit);
      const imported = exported.get(limit);
      if (imported && new Set(imported).size > 1) {
        throw new Error(`${file}: ${limit} has more than one value`);
      }
      const maxBytes = evaluateSize(limit) ?? local ?? imported?.[0];
      if (maxBytes === undefined) {
        throw new Error(`${file}: cannot find the value of ${limit}`);
      }
      handlers.push({
        file,
        pattern: `/api/${pattern.join("/")}`,
        path: `/api/${path.join("/")}`,
        maxBytes,
      });
    }
  }
  return handlers;
}

describe("every upload handler", () => {
  const handlers = uploadHandlers();

  it("is found in the source", () => {
    // The convocatoria, a document's PDF, DOCX import and images, and the
    // two signed PDFs: fewer means the search broke, not that they went.
    expect(handlers.length).toBeGreaterThanOrEqual(6);
    // The limits read from the source are the server's own constants; the
    // image's, imported here, checks the reading itself.
    const limitOf = (file: string) =>
      handlers.find((handler) => handler.file === file)?.maxBytes;
    expect(
      limitOf("assemblies/[assembly]/documents/[document]/images.post.ts"),
    ).toBe(DOCUMENT_IMAGE_MAX_BYTES);
    expect(
      limitOf(
        "assemblies/[assembly]/documents/[document]/signing/signed.post.ts",
      ),
    ).toBe(exportedSize("PDF_MAX_BYTES"));
    expect(
      limitOf("assemblies/[assembly]/documents/[document]/import.post.ts"),
    ).toBe(exportedSize("DOCX_MAX_BYTES"));
  });

  it("still refuses a body over its limit plus 64 KiB itself", () => {
    const source = readFileSync(
      join(root, "server/utils/domain/documents.ts"),
      "utf8",
    );
    expect(source).toContain("declared > maxBytes + 64 * 1024");
  });

  it.each(handlers.map((handler) => [handler.file, handler] as const))(
    "has a rule of its own above what it accepts: %s",
    (_file, handler) => {
      expect(resolveBucket(handler.path)).toBe(handler.pattern);
      const rules = resolveRules(handler.path);
      expect(rules.rateLimiter).toMatchObject({
        tokensPerInterval: 300,
        interval: 300_000,
      });
      // The module refuses a declared length at or over its limit; the
      // handler accepts one up to its limit plus 64 KiB and answers its own
      // 413, with the figure, above that.
      const size = rules.requestSizeLimiter as Record<string, number>;
      expect(size.maxUploadFileRequestInBytes).toBeGreaterThan(
        handler.maxBytes + 64 * 1024,
      );
    },
  );
});

describe("xss validator", () => {
  // The texts that the validator refused (SEG-1), in an amendment draft.
  const draft = {
    kind: "partial",
    ops: [
      {
        op: "replace",
        blockId: "block-1",
        from: 0,
        to: 3,
        text: "según la <<Ley>> y por más del >50 %",
        baseText: "Ley",
      },
    ],
    justification: "a -> b, porque x < y",
  };

  it("would have refused plain text with < or >", () => {
    // What xssValidator.js compares, with the default options.
    const serialized = JSON.stringify(draft);
    expect(new FilterXSS({}).process(serialized)).not.toBe(serialized);
    // ...while real markup it lets through went unchanged.
    const markup = JSON.stringify({ text: "<b>hola</b>" });
    expect(new FilterXSS({}).process(markup)).toBe(markup);
  });

  it.each([
    ...ROOM_PATHS,
    ...LIMITED_PATHS,
    ...Object.keys(UPLOAD_RULES),
    ...Object.keys(EXPORT_RULES),
    ...Object.keys(SEATING_IMAGE_RULES),
    ...Object.keys(AVATAR_IMAGE_RULES),
    ...Object.keys(SEATING_SYNC_RULES),
    ...Object.keys(DRIVE_RULES),
  ])("is off: %s", (path) => {
    expect(resolveRules(path).xssValidator).toBe(false);
  });

  it("leaves the amendment's text to Zod, which keeps it as written", () => {
    const parsed = amendmentDraftBodySchema.parse(draft);
    expect(parsed.ops[0]).toMatchObject({
      text: "según la <<Ley>> y por más del >50 %",
    });
    expect(parsed.justification).toBe("a -> b, porque x < y");
  });
});
