import type { AssemblyStatus } from "~~/shared/constants/domain";
import type {
  ControlSheetAmendmentBody,
  ControlSheetItemBody,
} from "~~/shared/types/api";
import { assemblyWritable } from "~~/shared/utils/closedAssembly";
import type { Actor } from "./actor";
import { assertAssemblyOpen } from "./documentRefusals";

/**
 * A closed assembly is read-only (owner's decision of 2026-12-16, after
 * SEG-9): the Mesa's accounts are institutional and pass from one team to
 * the next, so the next assembly's Mesa never changes the previous one.
 * Every write under /api/assemblies/[assembly] calls this once the route
 * has resolved the assembly and checked its own permission (so a hidden
 * assembly still answers 404 and a missing key 403 where the route checks
 * it), unless it is one of the writes still allowed after the close: one's
 * own notes, read marks, reading stats, presence, exports and the package,
 * the acta de acuerdos, signing approved texts, corrections of form and
 * conciliations, the control sheet's observations, Drive, and what an open
 * console still sends that changes no record. `server/closedAssemblyRoutes.test.ts`
 * holds every route to one side or the other.
 *
 * Only the Admin role (`actor.isAdmin`, the real role of the account the
 * request acts as) may still change a closed assembly without reopening
 * it. That bypass is this lock's alone: the checks that already refused a
 * closed assembly (assertAssemblyOpen, assertSessionOpen and the like) still
 * refuse it for an Admin too. Reopening (PUT .../status) is not locked.
 * The rule is assemblyWritable (shared/utils/closedAssembly.ts), which the
 * capabilities the server reports read too.
 */
export function assertAssemblyWritable(
  actor: Pick<Actor, "isAdmin">,
  assembly: { status: AssemblyStatus },
): void {
  if (assemblyWritable(actor, assembly)) return;
  assertAssemblyOpen(assembly.status);
}

/**
 * A control sheet PATCH that only writes the observations: the one field
 * of the sheet still written once the assembly is closed. The result and
 * «tratado» are locked like the rest.
 */
export function sheetBodyOnlyObservations(
  body: ControlSheetItemBody | ControlSheetAmendmentBody,
): boolean {
  const result = "result" in body ? body.result : undefined;
  return result === undefined && body.treated === undefined;
}
