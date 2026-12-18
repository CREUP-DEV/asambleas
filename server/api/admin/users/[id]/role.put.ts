import { defineEventHandler } from "h3";
import { readBodyWith } from "../../../../utils/core/http";
import { z } from "zod/v4";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { setUserRole } from "../../../../utils/auth/adminWrites";
import { requireAnyPermission } from "../../../../utils/auth/rbac";
import { validateAuthId } from "../../../../utils/validation";
import { entityIdSchema } from "~~/shared/utils/schemas/primitives";

const bodySchema = z.object({
  roleId: entityIdSchema,
});

/**
 * Changes a user's role (user:manage_roles; setUserRole). Only an Admin
 * gives or takes the Admin role, the last Admin who can sign in cannot leave
 * it, and an account without access keeps its role (409
 * `admin.users.errors.targetRevoked`).
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAnyPermission(event, [
    PERMISSION_KEYS.USER_MANAGE_ROLES,
  ]);
  const userId = validateAuthId(getRouterParam(event, "id"));

  const body = await readBodyWith(event, bodySchema, {
    message: "roleId requerido",
  });

  return setUserRole(event, caller, userId, body.roleId);
});
