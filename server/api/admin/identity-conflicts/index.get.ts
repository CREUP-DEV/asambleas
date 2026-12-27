import { defineEventHandler } from "h3";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import type { IdentityConflictsDto } from "~~/shared/types/api";
import { listIdentityConflicts } from "../../../utils/auth/identityConflicts";
import { requireAnyPermission } from "../../../utils/auth/rbac";

/**
 * The sign-ins refused because the address belongs to a user of another
 * Google account (user:manage_roles), oldest first, for the notice in
 * Usuarios.
 */
export default defineEventHandler(
  async (event): Promise<IdentityConflictsDto> => {
    await requireAnyPermission(event, [PERMISSION_KEYS.USER_MANAGE_ROLES]);
    return { items: await listIdentityConflicts() };
  },
);
