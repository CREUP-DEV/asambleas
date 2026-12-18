import { fail } from "../core/http";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db";
import { amendmentRelations, amendments } from "../../db/schema";
import type { RelationKind } from "../../../shared/constants/domain";
import type { RelationBody, RelationDto } from "../../../shared/types/api";
import { isUniqueConstraintViolation } from "../errors";
import { canModerate, canReviewAmendments } from "./actor";
import { recordEvent } from "./events";
import { isEntityId } from "~~/shared/utils/schemas/primitives";
import { toRelationDto } from "./amendmentRules";
import {
  assertNotFinal,
  type DocumentAmendmentContext,
  findAmendments,
  isVisible,
} from "./amendmentContext";
import { lockDocument } from "./amendmentLocks";

/**
 * Relations between amendments (part of amendments.ts, MAN-11).
 */

const SYMMETRIC_RELATIONS: RelationKind[] = ["incompatible", "duplicate"];

// Relations ------------------------------------------------------------------

function assertRelationRole(ctx: DocumentAmendmentContext): void {
  if (
    !canModerate(ctx.actor) &&
    !canReviewAmendments(ctx.actor) &&
    !ctx.isProponent
  ) {
    fail(403, "No tienes permiso para gestionar relaciones entre enmiendas");
  }
}

export async function createAmendmentRelation(
  ctx: DocumentAmendmentContext,
  body: RelationBody,
): Promise<RelationDto> {
  const { actor, document } = ctx;
  assertRelationRole(ctx);
  assertNotFinal(ctx);
  // Both ends belong to this document, so this kind would record a false
  // cross-document link.
  if (body.kind === "same_in_other_document") {
    fail(
      422,
      "Esta relación solo se puede registrar entre enmiendas de documentos distintos",
    );
  }

  const ends = await findAmendments(
    db,
    and(
      eq(amendments.documentId, document.id),
      inArray(amendments.id, [body.fromId, body.toId]),
    ),
  );
  if (ends.length !== 2 || !ends.every((row) => isVisible(ctx, row))) {
    fail(404, "Enmienda no encontrada");
  }
  if (ends.some((row) => row.status === "draft")) {
    fail(409, "No se pueden relacionar borradores");
  }

  if (SYMMETRIC_RELATIONS.includes(body.kind)) {
    const reverse = await db.query.amendmentRelations.findFirst({
      where: and(
        eq(amendmentRelations.fromId, body.toId),
        eq(amendmentRelations.toId, body.fromId),
        eq(amendmentRelations.kind, body.kind),
      ),
      columns: { id: true },
    });
    if (reverse) fail(409, "La relación ya existe");
  }

  try {
    const row = await db.transaction(async (tx) => {
      await lockDocument(tx, document.id, "share");
      const [created] = await tx
        .insert(amendmentRelations)
        .values({
          fromId: body.fromId,
          toId: body.toId,
          kind: body.kind,
          note: body.note ?? null,
          createdByUserId: actor.user.id,
        })
        .returning();
      for (const [entityId, otherId] of [
        [body.fromId, body.toId],
        [body.toId, body.fromId],
      ] as const) {
        await recordEvent(tx, {
          assemblyId: ctx.assembly.id,
          documentId: document.id,
          entityType: "amendment",
          entityId,
          type: "relation_created",
          payload: {
            relationId: created!.id,
            kind: body.kind,
            otherId,
            direction: entityId === body.fromId ? "from" : "to",
          },
          actor,
        });
      }
      return created!;
    });
    return toRelationDto(row);
  } catch (error) {
    if (isUniqueConstraintViolation(error)) fail(409, "La relación ya existe");
    throw error;
  }
}

export async function deleteAmendmentRelation(
  ctx: DocumentAmendmentContext,
  relationParam: string | undefined,
): Promise<{ success: true }> {
  const { actor, document } = ctx;
  assertRelationRole(ctx);
  assertNotFinal(ctx);
  if (!isEntityId(relationParam)) {
    fail(404, "Relación no encontrada");
  }

  const relation = await db.query.amendmentRelations.findFirst({
    where: eq(amendmentRelations.id, relationParam),
  });
  if (!relation) fail(404, "Relación no encontrada");
  const ends = await findAmendments(
    db,
    and(
      eq(amendments.documentId, document.id),
      inArray(amendments.id, [relation.fromId, relation.toId]),
    ),
  );
  if (ends.length !== 2 || !ends.every((row) => isVisible(ctx, row))) {
    fail(404, "Relación no encontrada");
  }

  await db.transaction(async (tx) => {
    await lockDocument(tx, document.id, "share");
    const deleted = await tx
      .delete(amendmentRelations)
      .where(eq(amendmentRelations.id, relation.id))
      .returning({ id: amendmentRelations.id });
    if (deleted.length === 0) fail(404, "Relación no encontrada");
    for (const [entityId, otherId] of [
      [relation.fromId, relation.toId],
      [relation.toId, relation.fromId],
    ] as const) {
      await recordEvent(tx, {
        assemblyId: ctx.assembly.id,
        documentId: document.id,
        entityType: "amendment",
        entityId,
        type: "relation_deleted",
        payload: {
          relationId: relation.id,
          kind: relation.kind,
          otherId,
          direction: entityId === relation.fromId ? "from" : "to",
        },
        actor,
      });
    }
  });
  return { success: true };
}
