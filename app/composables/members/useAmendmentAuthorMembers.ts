import type { MemberDto } from "~~/shared/types/api";
import { AMENDMENT_AUTHORS_QUERY } from "~/utils/executiveMembers";
import { useLazyReadFetch } from "../fetch/readFetch";

/**
 * The members a composer of amendments or transactionals offers as authors
 * (GET /api/members with `AMENDMENT_AUTHORS_QUERY`): the one list where an
 * account that does not see the executive offices reads them, to name them
 * as authors. The one definition of the shared key
 * `amendment-composer-members` (ARQ-23); both composers read it from here.
 * Client only and lazy, an empty list until it lands.
 */
export function useAmendmentAuthorMembers() {
  return useLazyReadFetch<MemberDto[]>("/api/members", {
    key: "amendment-composer-members",
    query: AMENDMENT_AUTHORS_QUERY,
    server: false,
    default: () => [],
  });
}
