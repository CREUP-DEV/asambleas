import { defineEventHandler, getRouterParam } from "h3";
import { z } from "zod/v4";
import { IDENTITY_RESOLUTIONS } from "~~/shared/constants/identity";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { resolveIdentityConflict } from "../../../../utils/auth/identityConflicts";
import { requireAnyPermission } from "../../../../utils/auth/rbac";
import { readBodyWith } from "../../../../utils/core/http";
import { validateCuid } from "../../../../utils/validation";

const bodySchema = z.object({ resolution: z.enum(IDENTITY_RESOLUTIONS) });

/**
 * Says who the Google account of a refused sign-in is (user:manage_roles;
 * resolveIdentityConflict): `same_account` links it to the user that holds
 * the address, `other_account` takes the address and the access from that user,
 * `release_address` only the address, and `dismissed` only drops the notice.
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAnyPermission(event, [
    PERMISSION_KEYS.USER_MANAGE_ROLES,
  ]);
  const id = validateCuid(getRouterParam(event, "id"));
  const { resolution } = await readBodyWith(event, bodySchema);
  return resolveIdentityConflict(event, caller, id, resolution);
});
