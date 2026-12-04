import { defineEventHandler } from "h3";
import type { AttendanceDto } from "~~/shared/types/api";
import {
  loadAttendance,
  requireAttendanceReader,
} from "../../../utils/domain/headcounts";
import { resolveAssemblyRoute } from "../../../utils/domain/assemblyRoute";

/**
 * Who attended the assembly: every member a headcount counted, in the room
 * or through a delegation (document:manage or session:moderate).
 */
export default defineEventHandler(async (event): Promise<AttendanceDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event, {
    viewer: true,
  });
  requireAttendanceReader(actor);
  return loadAttendance(assembly);
});
