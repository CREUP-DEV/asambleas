import type { MemberDto } from "~~/shared/types/api";
import { AMENDMENT_AUTHORS_QUERY } from "~/utils/executiveMembers";
import type { ApiGetOptions, useApi } from "../api/useApi";

/** The list of members: GET /api/members, in `orderMembers` order. */
export const MEMBERS_URL = "/api/members";

/**
 * The lists of members the app reads (ARQ-23), and the query each one asks
 * of GET /api/members. Every reader of the endpoint picks one here instead
 * of writing its query, so a change to the endpoint or its visibility rules
 * (offices collapsed into "CEA", `for=amendment`, guests, inactive ones)
 * is made in one place:
 *
 * - `active`: the active members, no query;
 * - `all`: inactive ones too (`all=1`), so an old id still has a name;
 * - `amendmentAuthors`: the authors a composer of amendments or
 *   transactionals offers (`AMENDMENT_AUTHORS_QUERY`), read only through
 *   `useAmendmentAuthorMembers`;
 * - `admin`: guests too (`all=1&guests=1`), the admin's «Miembros».
 *
 * Each list has one cache key (`membersKey`), shared by every reader of it
 * (`useMembers`), so one read serves them all.
 */
export const MEMBERS_QUERIES = {
  active: undefined,
  all: { all: 1 },
  amendmentAuthors: AMENDMENT_AUTHORS_QUERY,
  admin: { all: 1, guests: 1 },
} as const;

export type MembersVariant = keyof typeof MEMBERS_QUERIES;

/** Every list of members, in `MEMBERS_QUERIES` order. */
export const MEMBERS_VARIANTS = Object.keys(
  MEMBERS_QUERIES,
) as readonly MembersVariant[];

/**
 * The one cache key of a list of members (ARQ-23): one per query shape, the
 * same for every reader of that list, never written by hand.
 */
export function membersKey(
  variant: MembersVariant,
): `members:${MembersVariant}` {
  return `members:${variant}`;
}

/** The keys of every list, what a change to the members refreshes. */
export const MEMBERS_KEYS: readonly string[] = MEMBERS_VARIANTS.map(membersKey);

/**
 * One read of a list of members (`useApi().get`, no cache key): the handler
 * of `useMembers`, the one place that asks GET /api/members for a list.
 */
export function readMembers(
  api: Pick<ReturnType<typeof useApi>, "get">,
  variant: MembersVariant = "active",
  options?: ApiGetOptions,
): Promise<MemberDto[]> {
  const query = MEMBERS_QUERIES[variant];
  return api.get<MemberDto[]>(
    MEMBERS_URL,
    query ? { ...query } : undefined,
    options,
  );
}
