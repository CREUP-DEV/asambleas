import { and, eq, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { documents, members } from "../../db/schema";
import { AGREEMENTS_RECORD } from "~~/shared/constants/domain";

/**
 * The documents a member signs, as a condition on `documents` (user's
 * decisions of 2026-11-28): an acta (and the acta de acuerdos) when the
 * member is the Secretaría Ejecutiva, which certifies them; any other
 * signed document it presents as main presenter. Whom «Avisos» tells to
 * sign again and whom the home page asks to sign (loadWorkNews,
 * loadWorkSigning): an account that only manages documents may sign an
 * acta (canSignDocument) but is not asked to.
 */
export function signedByMember(memberId: string): SQL {
  const isSecretary = sql`exists (select 1 from ${members} where ${members.id} = ${memberId} and ${members.kind} = 'executive' and ${members.acronym} = 'SE')`;
  return or(
    and(
      ne(documents.kind, "minutes"),
      eq(documents.proponentMemberId, memberId),
      eq(documents.signed, true),
      isNull(documents.generated),
    ),
    and(
      eq(documents.kind, "minutes"),
      or(
        eq(documents.signed, true),
        eq(documents.generated, AGREEMENTS_RECORD),
      ),
      isSecretary,
    ),
  )!;
}
