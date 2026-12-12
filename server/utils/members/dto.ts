import { GENERIC_EXECUTIVE_MEMBER } from "~~/shared/constants/domain";
import type { MemberDto, MemberRef } from "~~/shared/types/api";
import type { members } from "../../db/schema";

export type MemberRow = typeof members.$inferSelect;

/**
 * The one place a MemberRef is built (ARQ-47): this mapper, its `OrNull`
 * form, the columns below and the loaders of ./refs (`loadMemberRefs`,
 * `loadMemberRef`, `MEMBER_REF_SELECT` for a core `select()`). A DTO that
 * extends it (the seating view's, with the university) builds on it.
 */
export function toMemberRef(
  member: Pick<MemberRow, "id" | "acronym" | "name" | "kind">,
): MemberRef {
  return {
    id: member.id,
    acronym: member.acronym,
    name: member.name,
    kind: member.kind,
  };
}

/** toMemberRef, or null when there is no member. */
export function toMemberRefOrNull(
  member:
    | Pick<MemberRow, "id" | "acronym" | "name" | "kind">
    | null
    | undefined,
): MemberRef | null {
  return member ? toMemberRef(member) : null;
}

/** The columns of a MemberRef for the relational API (`with: { member: { columns } }`). */
export const MEMBER_REF_COLUMNS = {
  id: true,
  acronym: true,
  name: true,
  kind: true,
} as const;

/** `image`: the photo GET /api/members found for it (memberImages). */
export function toMemberDto(
  member: MemberRow,
  image: string | null = null,
): MemberDto {
  return {
    ...toMemberRef(member),
    university: member.university,
    universityAcronym: member.universityAcronym,
    holderName: member.holderName,
    image,
    region: member.region,
    source: member.source,
    active: member.active,
    syncedAt: member.syncedAt?.toISOString() ?? null,
    updatedAt: member.updatedAt.toISOString(),
  };
}

/**
 * The one entry GET /api/members returns instead of the executive areas to
 * an account that may not see them: the generic "CEA", active while any
 * area is. It is not a row: it cannot be edited (its `updatedAt` is no lock
 * token) and no body may name it as a member.
 */
export function genericExecutiveMemberDto(areas: MemberDto[]): MemberDto {
  return {
    ...GENERIC_EXECUTIVE_MEMBER,
    university: null,
    universityAcronym: null,
    holderName: null,
    image: null,
    region: null,
    source: "manual",
    active: areas.some((area) => area.active),
    syncedAt: null,
    updatedAt: new Date(0).toISOString(),
  };
}

/** Canonical key for matching acronyms: the unique index is case-sensitive. */
export function acronymKey(acronym: string): string {
  return acronym.trim().toLocaleLowerCase("es");
}
