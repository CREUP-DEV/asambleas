import { defineEventHandler } from "h3";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import type { DriveStatusDto } from "~~/shared/types/api";
import { requireActor, requireCan } from "../../utils/domain/actor";
import { readDriveConfig } from "../../utils/drive/config";

/**
 * Whether the server has its Drive account, for whoever creates
 * assemblies: the creation form offers the new assembly's folder then.
 * Reads the environment only; never calls Google.
 */
export default defineEventHandler(async (event): Promise<DriveStatusDto> => {
  const actor = await requireActor(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_CREATE);
  return { configured: readDriveConfig() !== null };
});
