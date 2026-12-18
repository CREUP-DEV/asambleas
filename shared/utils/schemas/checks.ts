/**
 * Compile-time checks that a request type of `shared/types/api.ts` and the
 * schema that parses it agree (MAN-8). Types only: nothing here runs.
 *
 * Each schema module lists its pairs as
 * `export type _XSchemaChecks = SchemaChecks<[BodyMatches<Body, z.output<typeof bodySchema>>, …]>`.
 * A pair passes when both hold:
 * - the parsed body is assignable to the API type, so a handler that reads
 *   the schema's output gets what the client was told to send;
 * - the schema keeps every key of the API type. `z.object` drops an unknown
 *   key without a word (and `z.strictObject` refuses it with a 400), so a
 *   field added to the type and to the form but forgotten in the schema would
 *   never be saved. The check fails naming the missing keys.
 *
 * The keys are not required to be equal: a schema may accept a key the type
 * leaves out. On a union (a discriminated body), a key the type gives every
 * branch must be in every branch of the schema, and a key of any branch of
 * the type must be in some branch of the schema; which branch is not checked.
 */

/** Every key of every member of a union (`keyof` of a union gives only the common ones). */
type KeysOfAnyMember<T> = T extends unknown ? keyof T : never;

/** The keys of `T` that the schema output `U` does not carry. */
export type KeysMissingFromSchema<T, U> =
  | Exclude<keyof T, keyof U>
  | Exclude<KeysOfAnyMember<T>, KeysOfAnyMember<U>>;

/**
 * `true` when `U` (a schema's `z.output`) is assignable to `T` and carries
 * every key of `T`; otherwise `{ missingInSchema: <keys> }`, which
 * `SchemaChecks` refuses.
 */
export type BodyMatches<T, U extends T> = [
  KeysMissingFromSchema<T, U>,
] extends [never]
  ? true
  : { missingInSchema: KeysMissingFromSchema<T, U> };

/** Compiles only when every check of the list is `true`. */
export type SchemaChecks<Checks extends readonly true[]> = Checks;
