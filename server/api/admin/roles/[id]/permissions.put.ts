import { defineEventHandler, getRouterParam } from "h3";
import { readBodyWith } from "../../../../utils/core/http";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { permissionsBodySchema } from "~~/shared/utils/schemas/permissions";
import { setRolePermissions } from "../../../../utils/auth/adminWrites";
import { requireAnyPermission } from "../../../../utils/auth/rbac";
import { validateCuid } from "../../../../utils/validation";

/**
 * Sets the permissions of a role (role:manage_permissions;
 * setRolePermissions), with the body of a user's grants (`{ permissions }`).
 * Only an Admin may touch the Admin role (403 for anyone else, 400 for an
 * Admin), and a non-Admin may not lock its own role out of the admin
 * section nor raise its own access (403). 400 for a malformed body, 422 for
 * keys outside the catalog.
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAnyPermission(event, [
    PERMISSION_KEYS.ROLE_MANAGE_PERMISSIONS,
  ]);
  const roleId = validateCuid(getRouterParam(event, "id"));

  const body = await readBodyWith(event, permissionsBodySchema, {
    message: "La lista de permisos no es válida",
  });

  return setRolePermissions(event, caller, roleId, body.permissions);
});
