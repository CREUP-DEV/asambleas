import type { RolesDto } from "~~/shared/types/api";
import { useReadFetch } from "../fetch/useReadFetch";

/**
 * The roles (GET /api/admin/roles), for «Roles» and «Usuarios»: the one
 * definition of the shared key `admin-roles` (ARQ-23), so both pages read
 * one entry with the same options whichever mounts first. Await it, as both
 * pages do, or not.
 */
export function useAdminRolesFetch() {
  return useReadFetch<RolesDto>("/api/admin/roles", { key: "admin-roles" });
}
