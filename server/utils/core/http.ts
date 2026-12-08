import type { H3Event } from "h3";
import type { Readable } from "node:stream";
import { createError, getQuery, readBody, sendStream } from "h3";
import type {
  ErrorReason,
  ListedErrorReason,
} from "~~/shared/constants/errorReasons";
import { logError } from "./logger";
import type { StandardSchemaV1 } from "./standardSchema";

/**
 * The one way a server module refuses a request and reads what it sent
 * (ARQ-4): every domain module and handler throws through `fail` and
 * `notFound` and reads its body through `readBodyWith`, never a private copy
 * (`http.test.ts` fails a new `function fail(` in `server/utils/domain`).
 */

/**
 * The extra fields of a refusal (ARQ-1). The client branches on `reason`, a
 * code of the catalog in `shared/constants/errorReasons.ts`: the type
 * refuses any other, so a new code enters the catalog first. `reasons`
 * lists the problems of a body (validateOps, and `inconsistent_counts`),
 * whose codes are `LISTED_ERROR_REASONS`; `messageKey` is for the
 * global barriers and error pages. Any other field is the
 * refusal's own data (the row as it is now, the counts that block it…).
 * An `interface` is not assignable here (it has no index signature): give
 * such data a `type`.
 */
export type FailData = {
  reason?: ErrorReason;
  reasons?: readonly { index: number; reason: ListedErrorReason }[];
  messageKey?: string;
  [field: string]: unknown;
};

/**
 * The HTTP error `fail` throws, for a caller that builds it now and throws
 * it later. h3 keeps `data` only when it is truthy, so a missing one sends
 * none.
 */
export function httpError(
  statusCode: number,
  message: string,
  data?: FailData,
) {
  return createError({ statusCode, message, ...(data ? { data } : {}) });
}

/** Throws an HTTP error with its extra fields (`reason`, `messageKey`…). */
export function fail(
  statusCode: number,
  message: string,
  data?: FailData,
): never {
  throw httpError(statusCode, message, data);
}

/** Throws a 404: what a reader may not see answers like what is not there. */
export function notFound(message: string, data?: FailData): never {
  fail(404, message, data);
}

/** The 400 of a body or value that fails its schema. */
export const INVALID_DATA_MESSAGE = "Datos no válidos";
/** The 400 of a body that is not JSON. */
export const INVALID_BODY_MESSAGE = "Cuerpo de la petición no válido";
/** The 400 of a query string that fails its schema. */
export const INVALID_QUERY_MESSAGE = "Parámetros no válidos";

/** How a refusal of a value that fails its schema reads. */
export interface ParseOptions {
  /**
   * The 400's own text, in place of "Datos no válidos" with the issues: the
   * refusal then carries `data` and nothing else.
   */
  message?: string;
  /** Extra fields of that refusal, such as `messageKey`. */
  data?: FailData;
}

/** The value a schema returns once it has validated (zod's `z.output`). */
export type SchemaOutput<S extends StandardSchemaV1> =
  StandardSchemaV1.InferOutput<S>;

type ValidationResult<S extends StandardSchemaV1> = StandardSchemaV1.Result<
  SchemaOutput<S>
>;

/**
 * An issue's path as the 400 lists it, its keys joined with dots
 * (`items.0.name`): a segment given as an object (`{ key }`) reads as its
 * key.
 */
export function issuePath(issue: StandardSchemaV1.Issue): string {
  return (issue.path ?? [])
    .map((segment) =>
      String(typeof segment === "object" ? segment.key : segment),
    )
    .join(".");
}

/**
 * Validates now. `parseWith` and `readQueryWith` answer synchronously, so a
 * schema that validates asynchronously (an async refinement, or a zod check
 * that threw, which zod's Standard Schema retries asynchronously) is a
 * mistake of the caller: it answers 500. Its promise is caught so it never
 * rejects unhandled, and a rejection (the error a check threw, which the
 * TypeError would otherwise hide) is logged. Read an async schema with
 * `readBodyWith`.
 */
function validateNow<S extends StandardSchemaV1>(
  schema: S,
  value: unknown,
): ValidationResult<S> {
  const result = schema["~standard"].validate(value);
  if (result instanceof Promise) {
    result.catch((error: unknown) =>
      logError("http.schema", error, { action: "validate" }),
    );
    throw new TypeError(
      "Schema validated asynchronously (an async check, or a check that threw: see the http.schema log): read an async schema with readBodyWith",
    );
  }
  return result;
}

/** The value, or the 400 of a value that fails its schema. */
function parsedOrFail<S extends StandardSchemaV1>(
  result: ValidationResult<S>,
  options: ParseOptions,
): SchemaOutput<S> {
  if (!result.issues) return result.value;
  if (options.message !== undefined) fail(400, options.message, options.data);
  fail(400, INVALID_DATA_MESSAGE, {
    issues: result.issues.map((issue) => ({
      path: issuePath(issue),
      message: issue.message,
    })),
  });
}

/**
 * Validates a value already read (a body, a query) with a schema (any
 * Standard Schema: zod's, whose output type it keeps), answering 400 on
 * failure: "Datos no válidos" with each issue's path and message, or the
 * caller's own text. Synchronous: see `validateNow`.
 */
export function parseWith<S extends StandardSchemaV1>(
  schema: S,
  value: unknown,
  options: ParseOptions = {},
): SchemaOutput<S> {
  return parsedOrFail(validateNow(schema, value), options);
}

export interface ReadBodyOptions extends ParseOptions {
  /**
   * What a request with no body (or a JSON `null`) reads as, such as `{}`
   * for an endpoint whose fields are all optional. Without it the schema
   * sees `undefined`.
   */
  empty?: unknown;
}

/**
 * Reads and validates a JSON body: a body that is not JSON answers 400
 * "Cuerpo de la petición no válido", one that fails the schema as
 * `parseWith` says. The one reader that takes a schema validating
 * asynchronously.
 */
export async function readBodyWith<S extends StandardSchemaV1>(
  event: H3Event,
  schema: S,
  options: ReadBodyOptions = {},
): Promise<SchemaOutput<S>> {
  let raw: unknown;
  try {
    raw = await readBody(event);
  } catch {
    fail(400, INVALID_BODY_MESSAGE);
  }
  if (raw == null && "empty" in options) raw = options.empty;
  return parsedOrFail(await schema["~standard"].validate(raw), options);
}

/**
 * Validates the query string, answering 400 "Parámetros no válidos" (or the
 * caller's own text) on failure, without issues. Synchronous: see
 * `validateNow`.
 */
export function readQueryWith<S extends StandardSchemaV1>(
  event: H3Event,
  schema: S,
  options: ParseOptions = {},
): SchemaOutput<S> {
  const result = validateNow(schema, getQuery(event));
  if (result.issues) {
    fail(400, options.message ?? INVALID_QUERY_MESSAGE, options.data);
  }
  return result.value;
}

/**
 * Sends a stream as the response body and destroys it if the response closes
 * first (the reader aborted the download). h3's sendStream only calls
 * `abort()` on close, which a file or zip stream does not have, so without
 * this its descriptor would stay open for the life of the process.
 */
export function sendReadStream(event: H3Event, stream: Readable) {
  event.node.res.once("close", () => stream.destroy());
  return sendStream(event, stream);
}
