/**
 * Longest observations a sheet row keeps, well under an Excel cell (32,767
 * characters), so the download never cuts what was saved. Apart from the
 * control sheet's schemas (`shared/utils/schemas/controlSheet.ts`) so the
 * client reads it without loading zod.
 */
export const CONTROL_SHEET_OBSERVATIONS_MAX_LENGTH = 5000;
