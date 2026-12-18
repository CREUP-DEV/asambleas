import { defineEventHandler, getRouterParam } from "h3";
import { readBodyWith } from "../../utils/core/http";
import type { MemberDto } from "~~/shared/types/api";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { memberUpdateBodySchema } from "~~/shared/utils/schemas/member";
import { requireActor, requireCan } from "../../utils/domain/actor";
import { throwMemberMutationError } from "../../utils/members/refusals";
import { updateMember } from "../../utils/members/writes";
import { validateCuid } from "../../utils/validation";

/**
 * Edits name, kind, active and details, with optimistic locking
 * (updateMember).
 */
export default defineEventHandler(async (event): Promise<MemberDto> => {
  const actor = await requireActor(event);
  requireCan(actor, PERMISSION_KEYS.MEMBER_MANAGE);
  const memberId = validateCuid(getRouterParam(event, "id"), "Miembro");

  const body = await readBodyWith(event, memberUpdateBodySchema, {
    message: "Datos del miembro no válidos",
  });

  try {
    return await updateMember(event, actor, memberId, body);
  } catch (error) {
    throwMemberMutationError("members.update", error, event);
  }
});
