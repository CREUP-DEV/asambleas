import { fail } from "../core/http";
import type { AssemblyStatus } from "~~/shared/constants/domain";
import { ASSEMBLY_CLOSED_REASON } from "~~/shared/constants/errorReasons";

/**
 * The document 409s that are calendar rules, not a stale read: their codes
 * (`assembly_closed`, `documents_deadline_passed`) are in the catalog of
 * `shared/constants/errorReasons.ts`, which words each one, so the page
 * does not show the optimistic lock's «Alguien ha modificado estos datos».
 */

/** The diagnostic of `documents_deadline_passed` (DOCUMENTS_DEADLINE_PASSED_REASON). */
export const DOCUMENTS_DEADLINE_PASSED_MESSAGE =
  "El plazo de presentación de documentos ha terminado";

/**
 * 409 `assembly_closed` once the assembly is closed: nothing in it changes
 * any more. Every write that refuses a closed assembly words it with this
 * reason (ERR-2): documents, amendments, speaking turns.
 */
export function assertAssemblyOpen(status: AssemblyStatus): void {
  if (status === "closed") {
    fail(409, "La asamblea está cerrada", { reason: ASSEMBLY_CLOSED_REASON });
  }
}
