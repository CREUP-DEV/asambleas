import { createError, type H3Event } from "h3";
import { and, eq, ne, sql } from "drizzle-orm";
import type { z } from "zod/v4";
import { AUDIT_ACTIONS } from "~~/shared/constants/activity";
import type { MemberDto } from "~~/shared/types/api";
import type {
  memberCreateBodySchema,
  memberUpdateBodySchema,
} from "~~/shared/utils/schemas/member";
import { db } from "../../db";
import { members } from "../../db/schema";
import type { Actor } from "../domain/actor";
import { recordAudit } from "../domain/audit";
import {
  buildOptimisticLockCondition,
  staleWriteError,
} from "../optimisticLock";
import { toMemberDto } from "./dto";
import { memberAcronymTaken } from "./refusals";
import { memberAuditState } from "./sync";

/*
 * The members written by hand (ARQ-12): create and edit, each in its own
 * transaction with its audit row. The routes authorize, read the body and
 * answer (throwMemberMutationError words what fails).
 */

type MemberCreateBody = z.output<typeof memberCreateBodySchema>;
type MemberUpdateBody = z.output<typeof memberUpdateBodySchema>;

/** Creates a member by hand, typically an executive area (audit `member.create`). */
export async function createMember(
  event: H3Event,
  actor: Actor,
  body: MemberCreateBody,
): Promise<MemberDto> {
  const member = await db.transaction(async (tx) => {
    const [duplicate] = await tx
      .select({ id: members.id })
      .from(members)
      .where(sql`lower(${members.acronym}) = lower(${body.acronym})`)
      .limit(1);
    if (duplicate) {
      memberAcronymTaken();
    }

    const [created] = await tx
      .insert(members)
      .values({
        kind: body.kind,
        acronym: body.acronym,
        name: body.name,
        university: body.university ?? null,
        region: body.region ?? null,
        source: "manual",
        active: true,
      })
      .returning();
    if (!created) {
      throw createError({
        statusCode: 500,
        message: "No se pudo crear el miembro",
      });
    }

    await recordAudit(tx, {
      event,
      actor,
      action: AUDIT_ACTIONS.MEMBER_CREATE,
      targetType: "member",
      targetId: created.id,
      after: memberAuditState(created),
    });
    return created;
  });

  return toMemberDto(member);
}

/**
 * Edits name, kind, active and details, with optimistic locking. Writes
 * `member.update` (before/after) when a field changes.
 */
export async function updateMember(
  event: H3Event,
  actor: Actor,
  memberId: string,
  body: MemberUpdateBody,
): Promise<MemberDto> {
  const { updatedAt, ...changes } = body;

  const updated = await db.transaction(async (tx) => {
    const current = await tx.query.members.findFirst({
      where: eq(members.id, memberId),
    });
    if (!current) {
      throw createError({
        statusCode: 404,
        message: "Miembro no encontrado",
      });
    }

    if (changes.acronym !== undefined && changes.acronym !== current.acronym) {
      if (current.source !== "manual") {
        throw createError({
          statusCode: 422,
          message:
            "Las siglas de un miembro sincronizado se cambian en la intranet",
        });
      }
      const [duplicate] = await tx
        .select({ id: members.id })
        .from(members)
        .where(
          and(
            ne(members.id, memberId),
            sql`lower(${members.acronym}) = lower(${changes.acronym})`,
          ),
        )
        .limit(1);
      if (duplicate) {
        memberAcronymTaken();
      }
    }

    const values = Object.fromEntries(
      Object.entries(changes).filter(([, value]) => value !== undefined),
    ) as Partial<typeof members.$inferInsert>;

    const [row] = await tx
      .update(members)
      .set(values)
      .where(
        and(
          eq(members.id, memberId),
          buildOptimisticLockCondition(members.updatedAt, updatedAt),
        ),
      )
      .returning();
    if (!row) {
      throw staleWriteError(
        "El miembro ha cambiado mientras lo editabas. Recarga e inténtalo de nuevo",
      );
    }

    await recordAudit(tx, {
      event,
      actor,
      action: AUDIT_ACTIONS.MEMBER_UPDATE,
      targetType: "member",
      targetId: memberId,
      before: memberAuditState(current),
      after: memberAuditState(row),
    });
    return row;
  });

  return toMemberDto(updated);
}
