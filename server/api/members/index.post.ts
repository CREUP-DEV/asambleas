import { defineEventHandler, setResponseStatus } from "h3";
import { readBodyWith } from "../../utils/core/http";
import type { MemberDto } from "~~/shared/types/api";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { memberCreateBodySchema } from "~~/shared/utils/schemas/member";
import { requireActor, requireCan } from "../../utils/domain/actor";
import { throwMemberMutationError } from "../../utils/members/refusals";
import { createMember } from "../../utils/members/writes";

/** Creates a member by hand, typically an executive area (createMember). */
export default defineEventHandler(async (event): Promise<MemberDto> => {
  const actor = await requireActor(event);
  requireCan(actor, PERMISSION_KEYS.MEMBER_MANAGE);

  const body = await readBodyWith(event, memberCreateBodySchema, {
    message: "Datos del miembro no válidos",
  });

  try {
    const member = await createMember(event, actor, body);
    setResponseStatus(event, 201);
    return member;
  } catch (error) {
    throwMemberMutationError("members.create", error, event);
  }
});
