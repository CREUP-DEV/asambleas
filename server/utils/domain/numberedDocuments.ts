import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db";
import { assemblies, documents } from "../../db/schema";
import { keepsAgendaNumber } from "../../../shared/utils/agendaNumbering";
import { PUBLIC_DOCUMENT_STATUSES } from "../../../shared/utils/agendaSubmissions";
import type { Executor } from "./events";

/** A document whose item is numbered for everyone (keepsAgendaNumber). */
export interface NumberedDocument {
  id: string;
  agendaItemId: string;
  /** Withdrawn after it was published: its item reads «Retirado». */
  withdrawn: boolean;
}

/**
 * The documents of the assembly whose items are numbered for everyone: the
 * public ones and those withdrawn after they were published that keep
 * their number (keepsAgendaNumber, DOC-6). What the numbering asks for in
 * place of the public documents (unlistedAgendaItemIds and the exports);
 * never a reason to show a withdrawn document to anyone.
 */
export async function loadNumberedDocuments(
  assemblyId: string,
  executor: Executor = db,
): Promise<NumberedDocument[]> {
  const rows = await executor
    .select({
      id: documents.id,
      agendaItemId: documents.agendaItemId,
      status: documents.status,
      publishedAt: documents.publishedAt,
      endDate: assemblies.endDate,
    })
    .from(documents)
    .innerJoin(assemblies, eq(assemblies.id, documents.assemblyId))
    .where(
      and(
        eq(documents.assemblyId, assemblyId),
        inArray(documents.status, [...PUBLIC_DOCUMENT_STATUSES, "withdrawn"]),
      ),
    );
  return rows
    .filter((row) => keepsAgendaNumber(row, row.endDate))
    .map((row) => ({
      id: row.id,
      agendaItemId: row.agendaItemId,
      withdrawn: row.status === "withdrawn",
    }));
}
