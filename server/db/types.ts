import type { db } from "./index";

/**
 * The two types every query helper takes, defined once (ARQ-30). A type
 * import only: reading them never loads the pool nor `.env`.
 *
 * - `Tx`: an open transaction, the callback argument of `db.transaction`.
 *   Lock helpers want one: called with `db`, a `FOR ...` lock is released
 *   as soon as its statement ends.
 * - `Executor`: the database or an open transaction, for a read or a write
 *   that may run inside one.
 */
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Executor = typeof db | Tx;
