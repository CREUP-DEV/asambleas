import { defineEventHandler, getRouterParam } from "h3";
import { readBodyWith } from "../../../../utils/core/http";
import {
  assertAccountGrant,
  setUserMember,
} from "../../../../utils/auth/adminWrites";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { requireAnyPermission } from "../../../../utils/auth/rbac";
import { validateAuthId } from "../../../../utils/validation";
import { userMemberLinkBodySchema } from "~~/shared/utils/schemas/member";

/**
 * Links an account to the member it acts for (users.memberId), or unlinks it
 * with null (setUserMember). Role sync links Asociado, Sectorial and CEA
 * accounts by their intranet initials; this covers accounts without
 * initials and CEA accounts whose initials are the person's rather than the
 * area's. A CEA account keeps a manual link until its intranet initials
 * change; an Asociado or Sectorial account with initials is linked by them
 * again at its next sign-in (docs/api.md, "Linking accounts to members"),
 * except while a synced role an administrator gave by hand in place of
 * another synced role is kept because its intranet type has not changed
 * since the previous sync (keepsHandRole in server/utils/auth/roleSync.ts):
 * its link then stays as set here. Needs user:manage_roles; only an Admin
 * changes the member of its own account (403 otherwise, checked before the
 * body), since acting for a member is acting with its rights. Returns the
 * row as the admin users list shows it.
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAnyPermission(event, [
    PERMISSION_KEYS.USER_MANAGE_ROLES,
  ]);
  const userId = validateAuthId(getRouterParam(event, "id"));
  assertAccountGrant(caller, userId);

  const { memberId } = await readBodyWith(event, userMemberLinkBodySchema, {
    message: "Miembro no válido",
  });
  return setUserMember(event, caller, userId, memberId);
});
