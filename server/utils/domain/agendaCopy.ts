import { count, eq } from "drizzle-orm";
import { fail } from "../core/http";
import { db } from "../../db";
import { agendaItems, type assemblies } from "../../db/schema";
import { cuid } from "../../db/schema/common";
import type { AgendaCopyBody, AgendaDto } from "~~/shared/types/api";
import {
  AGENDA_COPY_SOURCE_EMPTY_REASON,
  AGENDA_NOT_EMPTY_REASON,
} from "~~/shared/constants/errorReasons";
import { AGENDA_MAX_ITEMS } from "~~/shared/constants/assembly";
import { agendaChildGroups } from "~~/shared/utils/agendaNumbering";
import {
  normalizeItemVoted,
  normalizeSubmissionKinds,
} from "~~/shared/utils/agendaSubmissions";
import type { Actor } from "./actor";
import { lockAssembly } from "./agendaWrites";
import {
  confirmFinalRootChange,
  loadAgendaDto,
  loadAgendaItems,
} from "./assemblies";
import { assertAssemblyOpen } from "./documentRefusals";
import { recordEvent } from "./events";
import { resolveAssembly } from "./resolvers";

/**
 * «Copiar el orden del día de otra asamblea» (UXS-16): the skeleton every
 * AGO repeats, taken from an earlier assembly instead of typed item by item.
 * Only the items written by hand travel, with their title, description,
 * nesting, order, what members present there (`acceptsSubmissions`,
 * `submissionKinds`) and «Se vota el punto»; never documents, amendments,
 * votes, results, the control sheet's notes, nor an item that carries a
 * document's title (an automatic sub-item, one kept after its document
 * moved away, one whose title is withheld), and nothing under one of
 * those. The copy only fills an empty agenda (409 `agenda_not_empty`), so a
 * second click never doubles it, and never of a closed assembly.
 */

type AssemblyRow = typeof assemblies.$inferSelect;
type AgendaItemRow = typeof agendaItems.$inferSelect;

/** What a source row needs for the plan. */
export type AgendaCopySource = Pick<
  AgendaItemRow,
  | "id"
  | "parentId"
  | "order"
  | "title"
  | "description"
  | "acceptsSubmissions"
  | "submissionKinds"
  | "voted"
  | "generatedForDocumentId"
  | "hiddenWithDocumentId"
  | "titleWithheld"
>;

/** One item to create, parents before their sub-items. */
export interface AgendaCopyEntry {
  /** The source item it copies. */
  sourceId: string;
  /** The source item of its parent; null for a root item. */
  parentSourceId: string | null;
  /** Its place among its copied siblings, from 0. */
  order: number;
  title: string;
  description: string | null;
  acceptsSubmissions: boolean;
  submissionKinds: AgendaItemRow["submissionKinds"];
  voted: boolean;
}

/**
 * An item written by hand: neither an automatic sub-item nor one that still
 * carries a document's title or withholds one. Only those are copied.
 */
export function copyableAgendaItem(item: AgendaCopySource): boolean {
  return (
    item.generatedForDocumentId === null &&
    item.hiddenWithDocumentId === null &&
    !item.titleWithheld
  );
}

/**
 * The items to create from a source agenda, in reading order (1, 1.1, 1.2,
 * 2...), so every parent comes before its sub-items. Siblings keep their
 * sequence and are numbered again from 0, as an item left out leaves no
 * gap; an item left out takes what is under it along. The submission kinds
 * and «Se vota el punto» go through the same normalization as a create.
 */
export function planAgendaCopy(
  items: readonly AgendaCopySource[],
): AgendaCopyEntry[] {
  const groups = agendaChildGroups(items);
  const plan: AgendaCopyEntry[] = [];
  const visit = (parentId: string | null) => {
    let order = 0;
    for (const item of groups.get(parentId) ?? []) {
      if (!copyableAgendaItem(item)) continue;
      const acceptsSubmissions = item.acceptsSubmissions;
      plan.push({
        sourceId: item.id,
        parentSourceId: parentId,
        order,
        title: item.title,
        description: item.description,
        acceptsSubmissions,
        submissionKinds: normalizeSubmissionKinds(
          acceptsSubmissions,
          item.submissionKinds,
        ),
        voted: normalizeItemVoted(acceptsSubmissions, item.voted),
      });
      order += 1;
      visit(item.id);
    }
  };
  visit(null);
  return plan;
}

/**
 * Copies the agenda of `body.sourceAssemblyId`, an assembly the actor sees,
 * into `assembly`, which must be open and without items. The rows go in one
 * insert under the assembly lock, and each records `agenda_item_created`
 * with `copiedFrom` (the source assembly), as a create does, so the history
 * and the live refresh see what they see of any new item. The
 * copy adds root items: on a final agenda it needs `confirmFinal` (409
 * `agenda_final` without it) and their events say `afterFinal`. Returns the
 * agenda as GET does. The caller checks `assembly:manage`.
 */
export async function copyAgenda(
  actor: Actor,
  assembly: AssemblyRow,
  body: AgendaCopyBody,
): Promise<AgendaDto> {
  if (body.sourceAssemblyId === assembly.id) {
    fail(422, "No se puede copiar el orden del día de la misma asamblea");
  }
  const source = await resolveAssembly(actor, body.sourceAssemblyId);
  const plan = planAgendaCopy(await loadAgendaItems(db, source.id));
  if (plan.length === 0) {
    fail(422, "La asamblea de origen no tiene puntos que copiar", {
      reason: AGENDA_COPY_SOURCE_EMPTY_REASON,
    });
  }
  if (plan.length > AGENDA_MAX_ITEMS) {
    fail(422, "El orden del día de origen tiene demasiados puntos");
  }

  await db.transaction(async (tx) => {
    const current = await lockAssembly(tx, assembly.id);
    assertAssemblyOpen(current.status);
    const [existing] = await tx
      .select({ total: count() })
      .from(agendaItems)
      .where(eq(agendaItems.assemblyId, assembly.id));
    if ((existing?.total ?? 0) > 0) {
      fail(409, "El orden del día ya tiene puntos", {
        reason: AGENDA_NOT_EMPTY_REASON,
      });
    }
    const afterFinal = await confirmFinalRootChange(
      tx,
      current.id,
      body.confirmFinal,
    );

    const ids = new Map(plan.map((entry) => [entry.sourceId, cuid()]));
    const newId = (sourceId: string) => ids.get(sourceId)!;
    // One statement: the parent key is checked at its end, and the plan
    // lists every parent first anyway.
    const created = await tx
      .insert(agendaItems)
      .values(
        plan.map((entry) => ({
          id: newId(entry.sourceId),
          assemblyId: assembly.id,
          parentId: entry.parentSourceId ? newId(entry.parentSourceId) : null,
          title: entry.title,
          description: entry.description,
          order: entry.order,
          acceptsSubmissions: entry.acceptsSubmissions,
          submissionKinds: entry.submissionKinds,
          voted: entry.voted,
        })),
      )
      .returning({ id: agendaItems.id });
    if (created.length !== plan.length) {
      fail(500, "No se pudo copiar el orden del día");
    }

    for (const entry of plan) {
      const parentId = entry.parentSourceId
        ? newId(entry.parentSourceId)
        : null;
      await recordEvent(tx, {
        assemblyId: assembly.id,
        entityType: "agenda_item",
        entityId: newId(entry.sourceId),
        type: "agenda_item_created",
        payload: {
          parentId,
          title: entry.title,
          ...(entry.acceptsSubmissions
            ? {
                acceptsSubmissions: true,
                submissionKinds: entry.submissionKinds,
              }
            : {}),
          ...(entry.voted ? { voted: true } : {}),
          ...(afterFinal && parentId === null ? { afterFinal: true } : {}),
          copiedFrom: source.id,
        },
        actor,
      });
    }
  });

  return loadAgendaDto(actor, assembly);
}
