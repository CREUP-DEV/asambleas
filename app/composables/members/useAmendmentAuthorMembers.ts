import { useMembers } from "./useMembers";

/**
 * The members a composer of amendments or transactionals offers as authors
 * (GET /api/members with `AMENDMENT_AUTHORS_QUERY`, the `amendmentAuthors`
 * list of `MEMBERS_QUERIES`): the one list where an account that does not
 * see the executive offices reads them, to name them as authors. Both
 * composers read it from here, under its shared key (ARQ-23). Client only
 * and lazy.
 */
export function useAmendmentAuthorMembers() {
  return useMembers("amendmentAuthors");
}
