import type { assemblies } from "../../db/schema";
import type { MeWorkAssemblyRef } from "~~/shared/types/api";
import { formatAssemblyLabel } from "~~/shared/utils/assemblyName";
import { buildAssemblySlug } from "~~/shared/utils/slug";

/**
 * How the work of the home page and «Avisos» names an assembly
 * (MeWorkAssemblyRef). A leaf: it imports only shared/ (rulesImports.test.ts
 * holds it there), so review.ts, workSigning.ts, notices.ts and
 * drive/notices.ts read it without importing one another (it lived in
 * review.ts, which made a cycle with workSigning.ts).
 */
export function assemblyRef(
  assembly: typeof assemblies.$inferSelect,
): MeWorkAssemblyRef {
  return {
    id: assembly.id,
    slug: buildAssemblySlug(assembly),
    label: formatAssemblyLabel(assembly),
    number: assembly.number,
    type: assembly.type,
  };
}
