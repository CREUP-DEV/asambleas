import { defineEventHandler, getRouterParam } from "h3";
import { readBodyWith } from "../../../../utils/core/http";
import {
  assertAccountGrant,
  setUserPermissions,
} from "../../../../utils/auth/adminWrites";
import { requireAnyPermission } from "../../../../utils/auth/rbac";
import { validateAuthId } from "../../../../utils/validation";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { permissionsBodySchema } from "~~/shared/utils/schemas/permissions";

/**
 * Sets the permissions granted to one user on top of their role, as the
 * full set (setUserPermissions). Needs user:manage_roles. A non-Admin may
 * not change its own account's grants (403, checked before the body), nor
 * add or remove a key it does not hold itself. 400 for a malformed body,
 * 422 for keys outside the catalog, 404 for an unknown user. Returns the
 * row as GET /api/admin/users lists it.
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAnyPermission(event, [
    PERMISSION_KEYS.USER_MANAGE_ROLES,
  ]);
  const userId = validateAuthId(getRouterParam(event, "id"));
  assertAccountGrant(caller, userId);

  const body = await readBodyWith(event, permissionsBodySchema, {
    message: "La lista de permisos no es válida",
  });
  return setUserPermissions(event, caller, userId, body.permissions);
});
