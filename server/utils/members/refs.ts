import { eq, inArray } from "drizzle-orm";
import type { MemberRef } from "~~/shared/types/api";
import { db } from "../../db";
import { members } from "../../db/schema";
import { toMemberRef } from "./dto";

/**
 * The columns of a MemberRef for a core `select()` (ARQ-47): spread them, or
 * nest them under a key, instead of listing the four again. An extension
 * adds its own (`{ ...MEMBER_REF_SELECT, university: members.university }`).
 * The relational API (`with: { member: { columns } }`) takes
 * MEMBER_REF_COLUMNS from ./dto instead. Kept apart from ./dto, which loads
 * no database module, so that the pure mappers stay importable anywhere.
 */
export const MEMBER_REF_SELECT = {
  id: members.id,
  acronym: members.acronym,
  name: members.name,
  kind: members.kind,
};

/** The MemberRef of each of these members, by id; unknown ids are left out. */
export async function loadMemberRefs(
  ids: Iterable<string>,
): Promise<Map<string, MemberRef>> {
  const list = [...new Set(ids)];
  if (list.length === 0) return new Map();
  const rows = await db
    .select(MEMBER_REF_SELECT)
    .from(members)
    .where(inArray(members.id, list));
  return new Map(rows.map((row) => [row.id, toMemberRef(row)]));
}

/** The MemberRef of one member, or null for none or an unknown id. */
export async function loadMemberRef(
  memberId: string | null,
): Promise<MemberRef | null> {
  if (!memberId) return null;
  const [row] = await db
    .select(MEMBER_REF_SELECT)
    .from(members)
    .where(eq(members.id, memberId))
    .limit(1);
  return row ? toMemberRef(row) : null;
}
