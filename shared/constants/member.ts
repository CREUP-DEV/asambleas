import type { RosterMemberKind } from "../types/api";

/**
 * Limits and fixed values of the members API
 * (`shared/utils/schemas/member.ts`), apart from its schemas so the client
 * reads them without loading zod.
 */

export const MEMBER_ACRONYM_MAX_LENGTH = 20;
export const MEMBER_NAME_MAX_LENGTH = 200;
export const MEMBER_DETAIL_MAX_LENGTH = 200;

/** Letters, digits and a few separators: "CEUM", "VPU", "CAUB", "UC3M", "DA-UPM". */
export const MEMBER_ACRONYM_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} .&'/-]*$/u;

/**
 * `for=amendment`: the list an amendment or transactional composer offers
 * as authors, with the real executive areas (MEMBER_LIST_FOR_AMENDMENT).
 */
export const MEMBER_LIST_FOR_AMENDMENT = "amendment";

/** The member kinds the intranet roster lists (RosterMemberKind). */
export const ROSTER_MEMBER_KINDS = [
  "asociado",
  "sectorial",
  "executive",
] as const satisfies readonly RosterMemberKind[];

/** Largest Intranet id the platform stores (Postgres `integer`). */
export const INTRANET_ID_MAX = 2_147_483_647;
