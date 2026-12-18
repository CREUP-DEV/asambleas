import type { AssemblyStatus } from "../constants/domain";
import type { AmendmentCapabilities } from "../types/api";

/**
 * A closed assembly is read-only for everyone but the Admin role (owner's
 * decision of 2026-12-16, after SEG-9): whether `actor` may still change
 * it. The server's lock (assertAssemblyWritable,
 * server/utils/domain/closedAssembly.ts) refuses with it, and the
 * capabilities the server reports (`AssemblyCapabilities.write` and the
 * locked flags of the document, amendment and seating DTOs, lockWrites)
 * read it, so the client offers nothing the lock refuses. `isAdmin` is the
 * real role of the account the request acts as.
 */
export function assemblyWritable(
  actor: { isAdmin: boolean },
  assembly: { status: AssemblyStatus },
): boolean {
  return actor.isAdmin || assembly.status !== "closed";
}

/**
 * `can` with the flags in `keys` turned off when the assembly is not
 * `writable` (assemblyWritable): the capabilities of the writes the lock
 * refuses. The others (notes, signing, corrections of form, reading
 * rights such as `moderate`) are left as the caller computed them.
 */
export function lockWrites<T extends object>(
  can: T,
  writable: boolean,
  keys: readonly BooleanKeys<T>[],
): T {
  if (writable) return can;
  const locked = { ...can } as unknown as Record<PropertyKey, boolean>;
  for (const key of keys) locked[key] = false;
  return locked as unknown as T;
}

/** The keys of `T` whose value is a boolean. */
type BooleanKeys<T> = {
  [P in keyof T]: T[P] extends boolean ? P : never;
}[keyof T];

/**
 * What a closed assembly locks of AmendmentCapabilities (lockWrites,
 * server/utils/domain/amendmentDtos.ts): all of it but `edit`. `moderate`
 * and `review` open only actions on the client (the relations, the
 * parties' answers, reclassifying, the authors, recording the assembly's
 * admission), never what the reader reads, which the server decides.
 * `edit` stays as computed: the client also reads it as «the viewer's own
 * draft» («Mis enmiendas», the correction badge, workspace.ts) and gates
 * editing and deleting the draft with `AssemblyCapabilities.write`; the
 * server refuses both anyway.
 */
export const LOCKED_AMENDMENT_CAPABILITIES = [
  "submit",
  "withdraw",
  "accept",
  "position",
  "validate",
  "publish",
  "unvalidate",
  "revise",
  "moderate",
  "review",
] as const satisfies readonly Exclude<keyof AmendmentCapabilities, "edit">[];
