import { and, asc, eq, isNull } from "drizzle-orm";
import type { db } from "../../db";
import { amendments, documents } from "../../db/schema";
import type { Milestones } from "~~/shared/utils/calendar";
import type { Actor } from "./actor";
import { clearLateOnExtension } from "./amendments";
import type { resolveAssembly } from "./resolvers";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type AssemblyRow = Awaited<ReturnType<typeof resolveAssembly>>;

/**
 * Extending the amendment deadline puts the late amendments presented
 * before the new one back on time (user's decision of 2026-12-11, ENM-10;
 * clearLateOnExtension in amendments.ts, which says what changes). The two
 * writers of a deadline call these in their own transaction, after writing
 * it; shortening it changes nothing.
 */

/**
 * A document's own deadline (`amendmentsCloseAt`) changed (updateDocument,
 * which holds the document NO KEY UPDATE): `previousCloseAt` is its value
 * before, and the assembly's milestones did not move.
 */
export async function clearLateOnDocumentDeadline(
  tx: Tx,
  input: {
    actor: Actor;
    assembly: AssemblyRow;
    documentId: string;
    milestones: Milestones;
    previousCloseAt: Date | null;
  },
): Promise<string[]> {
  return clearLateOnExtension(tx, {
    actor: input.actor,
    assembly: input.assembly,
    documentId: input.documentId,
    milestones: input.milestones,
    previous: {
      milestones: input.milestones,
      amendmentsCloseAt: input.previousCloseAt,
    },
    now: new Date(),
  });
}

/**
 * The assembly's `amendments_close` milestone changed (PUT .../calendar,
 * which holds the assembly NO KEY UPDATE): every document that falls back
 * to it (no deadline of its own) and has late amendments, in id order
 * ("Row locks"). `milestones` are the assembly's after the change, and
 * `previousClose` the milestone's date before it (null when it had none).
 */
export async function clearLateOnAssemblyDeadline(
  tx: Tx,
  input: {
    actor: Actor;
    assembly: AssemblyRow;
    milestones: Milestones;
    previousClose: Date | null;
  },
): Promise<string[]> {
  const previous: Milestones = { ...input.milestones };
  if (input.previousClose) previous.amendments_close = input.previousClose;
  else delete previous.amendments_close;
  const rows = await tx
    .selectDistinct({ id: documents.id })
    .from(documents)
    .innerJoin(amendments, eq(amendments.documentId, documents.id))
    .where(
      and(
        eq(documents.assemblyId, input.assembly.id),
        isNull(documents.amendmentsCloseAt),
        eq(amendments.late, true),
      ),
    )
    .orderBy(asc(documents.id));
  const now = new Date();
  const cleared: string[] = [];
  for (const row of rows) {
    cleared.push(
      ...(await clearLateOnExtension(tx, {
        actor: input.actor,
        assembly: input.assembly,
        documentId: row.id,
        milestones: input.milestones,
        previous: { milestones: previous },
        now,
      })),
    );
  }
  return cleared;
}
