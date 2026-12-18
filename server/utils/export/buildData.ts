import { and, asc, eq, inArray } from "drizzle-orm";
import { alternativeLetter } from "../../../shared/utils/alternativesVote";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { db } from "../../db";
import {
  agendaItems,
  amendments,
  assemblies,
  documents,
  documentImages,
  documentVersions,
  votes,
} from "../../db/schema";
import type { AssemblySettings } from "../../../shared/constants/domain";
import type { AmendmentOp, Block } from "../../../shared/types/content";
import { withdrawnAgendaItemIds } from "../../../shared/utils/agendaNumbering";
import {
  hiddenTitleItemIds,
  visibleAgendaItems,
} from "../../../shared/utils/agendaSubmissions";
import { loadNumberedDocuments } from "../domain/numberedDocuments";
import { consolidateApproved } from "../../../shared/utils/content/passages";
import { positionsArePublic } from "../../../shared/utils/positions";
import { formatAssemblyLabel } from "../../../shared/utils/assemblyName";
import { rejectionBase } from "../../../shared/utils/votes";
import type { Actor } from "../domain/actor";
import { assemblySettings, loadAmendmentVisibility } from "../domain/documents";
import { loadPassageWordings, wordingInputs } from "../domain/wordings";
import { getImageDir, imageFileName } from "../domain/documentImages";
import { logError } from "../core/logger";
import { withCoPresenterIds } from "../domain/presenters";
import type { VoteRow } from "../domain/votes";
import {
  canSeeAssembly,
  canSeeDocument,
  canSeeExecutiveMembers,
  visibleAcronym,
} from "../domain/visibility";
import { loadActorForUser, publicExportActor } from "./actor";
import {
  amendmentCode,
  amendmentCodes,
  buildAgendaTree,
  buildAnnexRows,
  consolidationInput,
  type AnnexAmendment,
} from "./mapping";
import {
  storedPendingPassages,
  storedUnappliedAmendments,
} from "../../../shared/utils/content/pendingPassages";
import type {
  DocumentExportData,
  ExportAssembly,
  ExportBody,
  ExportDocumentMeta,
  ExportVote,
} from "./pdfBuilder";
import type { ExportImage } from "./content";
import type { DocumentExportJobData } from "./queue";
import {
  EXPORT_REFUSAL_MESSAGES,
  ExportRejectedError,
  exportRefusal,
  pickCleanVersion,
} from "./rules";

/**
 * Loads everything a PDF needs, as the requester may see it when the job
 * runs: visibility is checked again with their current role and member.
 * Anything the requester can no longer export fails the job without retry.
 */

type AssemblyRow = typeof assemblies.$inferSelect;
type DocumentRow = typeof documents.$inferSelect;

async function requireExportActor(userId: string): Promise<Actor> {
  const actor = await loadActorForUser(userId);
  if (!actor) throw new ExportRejectedError("The requester no longer exists");
  return actor;
}

async function requireExportAssembly(
  actor: Actor,
  assemblyId: string,
): Promise<AssemblyRow> {
  const assembly = await db.query.assemblies.findFirst({
    where: eq(assemblies.id, assemblyId),
  });
  if (!assembly || !canSeeAssembly(actor, assembly)) {
    throw new ExportRejectedError(
      "The assembly is gone or hidden from the requester",
    );
  }
  return assembly;
}

export function toExportAssembly(assembly: AssemblyRow): ExportAssembly {
  return {
    label: formatAssemblyLabel(assembly),
    number: assembly.number,
    type: assembly.type,
    startDate: assembly.startDate,
    endDate: assembly.endDate,
    location: assembly.location,
  };
}

/** Its option in a vote between alternatives, and that option's votes. */
function alternativeOf(
  vote: VoteRow,
  amendmentId: string,
): { alternative?: { option: string; count: number } } {
  const index =
    vote.options?.findIndex((option) =>
      option.amendmentIds.includes(amendmentId),
    ) ?? -1;
  if (index < 0) return {};
  return {
    alternative: {
      option: alternativeLetter(index),
      count: vote.options![index]!.count,
    },
  };
}

/** `settings`: the assembly's, for the base a rejection names. */
export function toExportVote(
  vote: VoteRow,
  settings: Pick<AssemblySettings, "denominator">,
): ExportVote {
  return {
    inFavor: vote.inFavor,
    against: vote.against,
    abstentions: vote.abstentions,
    blank: vote.blank,
    invalid: vote.invalid,
    majority: vote.majority,
    result: vote.result,
    method: vote.method,
    // An assent the approval line words «unanimidad».
    unanimous: vote.unanimous,
    rejectionBase: rejectionBase(vote, settings),
    recordedAt: vote.recordedAt,
  };
}

export async function loadVotes(
  ids: (string | null)[],
): Promise<Map<string, VoteRow>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return new Map();
  const rows = await db.select().from(votes).where(inArray(votes.id, wanted));
  return new Map(rows.map((row) => [row.id, row]));
}

export async function loadVersionBlocks(
  ids: string[],
): Promise<Map<string, Block[]>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: documentVersions.id, blocks: documentVersions.blocks })
    .from(documentVersions)
    .where(inArray(documentVersions.id, [...new Set(ids)]));
  return new Map(rows.map((row) => [row.id, row.blocks]));
}

/**
 * The passages each consolidated version leaves pending conciliation
 * (user's decisions of 2026-11-21), as the files name them: the codes of
 * the approved amendments that collide there and its first block in the
 * text. After them, the approved amendments it could not apply (user's
 * decision of 2026-12-09), one entry each with `unapplied` and no block.
 * Versions whose text is final are left out.
 */
export async function loadPendingConciliation(
  versionIds: (string | null | undefined)[],
): Promise<
  Map<string, NonNullable<ExportDocumentMeta["pendingConciliation"]>>
> {
  const ids = [...new Set(versionIds.filter((id): id is string => !!id))];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      id: documentVersions.id,
      pending: documentVersions.pendingPassages,
      unapplied: documentVersions.unappliedAmendments,
    })
    .from(documentVersions)
    .where(inArray(documentVersions.id, ids));
  const pending = rows
    .map(
      (row) =>
        [
          row.id,
          storedPendingPassages(row.pending),
          storedUnappliedAmendments(row.unapplied),
        ] as const,
    )
    .filter(
      ([, passages, unapplied]) => passages.length > 0 || unapplied.length > 0,
    );
  const amendmentIds = [
    ...new Set(
      pending.flatMap(([, passages, unapplied]) => [
        ...passages.flatMap((passage) => passage.amendmentIds),
        ...unapplied.map((conflict) => conflict.amendmentId),
      ]),
    ),
  ];
  const codes =
    amendmentIds.length > 0
      ? await db
          .select({
            id: amendments.id,
            code: amendments.code,
            number: amendments.number,
          })
          .from(amendments)
          .where(inArray(amendments.id, amendmentIds))
      : [];
  const codeOf = new Map(codes.map((row) => [row.id, amendmentCode(row)]));
  return new Map(
    pending.map(([id, passages, unapplied]) => [
      id,
      [
        ...passages.map((passage) => ({
          blockId: passage.textBlockIds[0] ?? null,
          codes: passage.amendmentIds.map(
            (amendmentId) => codeOf.get(amendmentId) ?? "?",
          ),
        })),
        ...unapplied.map((conflict) => ({
          blockId: null,
          codes: [codeOf.get(conflict.amendmentId) ?? "?"],
          unapplied: true as const,
        })),
      ],
    ]),
  );
}

async function loadAgenda(assemblyId: string) {
  return db
    .select({
      id: agendaItems.id,
      parentId: agendaItems.parentId,
      title: agendaItems.title,
      description: agendaItems.description,
      order: agendaItems.order,
      generatedForDocumentId: agendaItems.generatedForDocumentId,
      hiddenWithDocumentId: agendaItems.hiddenWithDocumentId,
      titleWithheld: agendaItems.titleWithheld,
    })
    .from(agendaItems)
    .where(eq(agendaItems.assemblyId, assemblyId));
}

/**
 * What a PDF prints of a document besides its text: its title, kind and
 * reference, and the final vote under the title. Nothing in it depends on
 * who reads (the presenters and the agenda item are not printed, I18N-13).
 */
export function documentMeta(
  document: DocumentRow,
  finalVote: VoteRow | undefined,
  settings: Pick<AssemblySettings, "denominator">,
): ExportDocumentMeta {
  return {
    title: document.title,
    reference: document.reference,
    kind: document.kind,
    format: document.format,
    fileName: document.fileName,
    finalVote: finalVote ? toExportVote(finalVote, settings) : null,
    generated: document.generated ?? null,
  };
}

// Document export -------------------------------------------------------------

type LoadedAmendment = AnnexAmendment & {
  ops: AmendmentOp[];
  /** Its authors name a CEA office by its acronym (SEG-5). */
  namesOffice: boolean;
};

/** `actor` is the requester: it decides how the authors' offices read. */
async function loadAnnexAmendments(
  actor: Actor,
  documentId: string,
): Promise<LoadedAmendment[]> {
  const rows = await db.query.amendments.findMany({
    where: eq(amendments.documentId, documentId),
    columns: {
      id: true,
      number: true,
      code: true,
      kind: true,
      status: true,
      admission: true,
      late: true,
      approvalMethod: true,
      decidedAt: true,
      positionKey: true,
      outcomeVoteId: true,
      ops: true,
    },
    with: {
      authors: {
        with: { member: { columns: { id: true, acronym: true, kind: true } } },
      },
      sources: { columns: { sourceId: true } },
      derived: { columns: { transactionalId: true } },
      position: { columns: { position: true } },
    },
    orderBy: [asc(amendments.number), asc(amendments.createdAt)],
  });
  const outcomeVotes = await loadVotes(rows.map((row) => row.outcomeVoteId));
  const seesOffices = canSeeExecutiveMembers(actor);
  return rows.map((row) => {
    const vote = row.outcomeVoteId
      ? outcomeVotes.get(row.outcomeVoteId)
      : undefined;
    return {
      id: row.id,
      number: row.number,
      code: row.code,
      kind: row.kind,
      status: row.status,
      admission: row.admission,
      late: row.late,
      approvalMethod: row.approvalMethod,
      decidedAt: row.decidedAt,
      positionKey: row.positionKey,
      answer: row.position?.position ?? null,
      // Several offices read as one "CEA" for a reader who may not see them.
      authors: [
        ...new Set(
          row.authors.map((author) => visibleAcronym(actor, author.member)),
        ),
      ].sort((a, b) => a.localeCompare(b)),
      namesOffice:
        seesOffices &&
        row.authors.some((author) => author.member.kind === "executive"),
      sourceIds: row.sources.map((source) => source.sourceId),
      derivedIds: row.derived.map((derived) => derived.transactionalId),
      vote: vote
        ? {
            inFavor: vote.inFavor,
            against: vote.against,
            abstentions: vote.abstentions,
            blank: vote.blank,
            method: vote.method,
            ...alternativeOf(vote, row.id),
          }
        : null,
      ops: row.ops,
    };
  });
}

/**
 * The annotated text: its marks and annex. Like the clean PDF, it names the
 * authors as the requester reads them (the Secretaría and the Mesa read the
 * real offices, a delegate the generic "CEA"). Which amendments it carries
 * is the same for everyone: only the published ones (publicExportActor
 * decides it), so an amendment presented but never published (withdrawn
 * before, declared inadmissible, still awaiting validation) never reaches a
 * file that is filed with the minutes. When it names an office, its annex
 * says it is for internal use (`namesExecutiveOffices`, SEG-5).
 */
export async function annotatedBody(
  actor: Actor,
  document: Pick<DocumentRow, "id" | "baseVersionId"> &
    Partial<
      Pick<
        DocumentRow,
        | "positionsPublishedAt"
        | "positionsDebateStartedAt"
        | "finalVoteId"
        | "consolidatedVersionId"
      >
    >,
): Promise<ExportBody> {
  const baseVersionId = document.baseVersionId!;
  const [baseBlocks, amendmentRows, { visible }] = await Promise.all([
    loadVersionBlocks([baseVersionId]),
    loadAnnexAmendments(actor, document.id),
    loadAmendmentVisibility(db, publicExportActor(), document),
  ]);

  // Only what everyone may read: an amendment that is not published stays
  // out of the text, its codes and the annex. Deciding one needs it
  // published, so for approved amendments this is a second guard.
  const readable = amendmentRows.filter((row) => visible.has(row.id));
  // The text as the final vote fixes it: the Mesa's wordings over the
  // readable amendments apply (shared/utils/content/passages.ts).
  const wordings = (await loadPassageWordings(db, document.id)).filter((row) =>
    row.amendmentIds.every((id) => visible.has(id)),
  );
  const result = consolidateApproved(
    baseBlocks.get(baseVersionId) ?? [],
    consolidationInput(readable),
    { wordings: wordingInputs(wordings) },
  );
  // The passages the final vote left pending conciliation stay pending in
  // the annex until they are conciliated (user's decisions of 2026-11-21).
  const stillPending = new Set<string>();
  if (document.consolidatedVersionId) {
    const [version] = await db
      .select({ pending: documentVersions.pendingPassages })
      .from(documentVersions)
      .where(eq(documentVersions.id, document.consolidatedVersionId));
    for (const passage of storedPendingPassages(version?.pending)) {
      stillPending.add(passage.key);
    }
  }
  return {
    variant: "annotated",
    blocks: result.annotated,
    codes: amendmentCodes(readable),
    wordingIds: result.wordingIds,
    // A requester who sees the offices reads them named: the annex says it
    // is for internal use (SEG-5).
    namesExecutiveOffices: readable.some((row) => row.namesOffice),
    annex: buildAnnexRows({
      amendments: readable,
      visibleIds: visible,
      conflicts: result.conflicts,
      // Once the text is voted only what it left pending conciliation is
      // pending: a passage voted before the Mesa worded passages (both
      // touching changes applied) stays so.
      passages:
        document.finalVoteId || document.consolidatedVersionId
          ? result.passages.filter(
              (passage) =>
                passage.status === "worded" ||
                (passage.status === "pending" && stillPending.has(passage.key)),
            )
          : result.passages,
      superseded: result.superseded,
      // The order the room debated them in (inDebateOrder).
      byAnswer: positionsArePublic({
        positionsPublishedAt: document.positionsPublishedAt ?? null,
        positionsDebateStartedAt: document.positionsDebateStartedAt ?? null,
      }),
    }),
  };
}

/**
 * The images the exported text shows, read from disk as data URLs. Only
 * images of the documents being exported: content never points elsewhere
 * (assertImagesBelong), and this keeps it so. One missing on disk is left
 * out (the PDF shows its description instead) and logged.
 */
export async function loadExportImages(
  documentIds: string[],
  blocks: { type: string; image?: { asset: string } }[],
): Promise<Record<string, ExportImage>> {
  const assets = new Set<string>();
  for (const block of blocks) {
    if (block.type === "image" && block.image) assets.add(block.image.asset);
  }
  if (assets.size === 0 || documentIds.length === 0) return {};
  const rows = await db
    .select({
      id: documentImages.id,
      mimeType: documentImages.mimeType,
      width: documentImages.width,
      height: documentImages.height,
    })
    .from(documentImages)
    .where(
      and(
        inArray(documentImages.id, [...assets]),
        inArray(documentImages.documentId, documentIds),
      ),
    );
  const images: Record<string, ExportImage> = {};
  for (const row of rows) {
    const name = imageFileName(row.id, row.mimeType);
    if (!name) continue;
    try {
      const data = await readFile(join(getImageDir(), name));
      images[row.id] = {
        dataUrl: `data:${row.mimeType};base64,${data.toString("base64")}`,
        width: row.width,
        height: row.height,
      };
    } catch (error) {
      logError("export.loadExportImages", error);
    }
  }
  return images;
}

async function cleanBody(
  actor: Actor,
  document: DocumentRow,
): Promise<ExportBody> {
  const picked = pickCleanVersion(actor, document);
  if (!picked) throw new ExportRejectedError(EXPORT_REFUSAL_MESSAGES.no_text);
  const blocks = await loadVersionBlocks([picked.versionId]);
  return {
    variant: "clean",
    source: picked.source,
    blocks: blocks.get(picked.versionId) ?? [],
  };
}

export async function buildDocumentExportData(
  job: DocumentExportJobData,
): Promise<DocumentExportData> {
  const actor = await requireExportActor(job.requestedBy);
  const assembly = await requireExportAssembly(actor, job.assemblyId);
  const row = await db.query.documents.findFirst({
    where: and(
      eq(documents.id, job.documentId),
      eq(documents.assemblyId, assembly.id),
    ),
  });
  // Co-presenters see a draft like its main presenter.
  const document = row ? (await withCoPresenterIds(db, [row]))[0] : undefined;
  if (!document || !canSeeDocument(actor, document)) {
    throw new ExportRejectedError(
      "The document is gone or hidden from the requester",
    );
  }
  const refusal = exportRefusal(actor, document, job.variant);
  if (refusal) throw new ExportRejectedError(EXPORT_REFUSAL_MESSAGES[refusal]);

  // The annex names the authors as the requester reads them.
  const [finalVotes, body] = await Promise.all([
    loadVotes([document.finalVoteId]),
    job.variant === "annotated"
      ? annotatedBody(actor, document)
      : cleanBody(actor, document),
  ]);
  const [images, pendingConciliation] = await Promise.all([
    loadExportImages([document.id], body.blocks),
    loadPendingConciliation([document.consolidatedVersionId]),
  ]);

  return {
    images,
    assembly: toExportAssembly(assembly),
    document: {
      ...documentMeta(
        document,
        document.finalVoteId ? finalVotes.get(document.finalVoteId) : undefined,
        assemblySettings(assembly),
      ),
      pendingConciliation: document.consolidatedVersionId
        ? (pendingConciliation.get(document.consolidatedVersionId) ?? [])
        : [],
    },
    body,
    generatedAt: new Date(),
  };
}

// The published agenda --------------------------------------------------------

/**
 * The agenda as everyone reads it, with the documents it publishes: the
 * published ones (`documents`, agenda order in `agenda.documentOrder`) and
 * the postponed ones (`postponed`), which everyone still reads in the
 * platform, frozen as they were with their published amendments: the
 * documentation package prints them too (loadPackageSource), the acta de
 * acuerdos does not. An item that carries the title of a document that is
 * not public (its automatic sub-item, or one kept after it moved away or
 * was deleted) is left out, or kept without that title (`titleHidden`) when
 * it holds something published. The item of a document withdrawn after it
 * was published that keeps its number (loadNumberedDocuments, DOC-6) stays,
 * with its title, marked `withdrawn`; the document is not printed. The same
 * for every requester, managers included: the documentation package goes
 * round.
 */
export async function loadPublishedAgenda(assemblyId: string) {
  const [allAgendaRows, documentRows, postponedRows, numbered] =
    await Promise.all([
      loadAgenda(assemblyId),
      db.query.documents.findMany({
        where: and(
          eq(documents.assemblyId, assemblyId),
          eq(documents.status, "published"),
        ),
        orderBy: [asc(documents.createdAt), asc(documents.id)],
      }),
      db.query.documents.findMany({
        where: and(
          eq(documents.assemblyId, assemblyId),
          eq(documents.status, "postponed"),
        ),
        orderBy: [asc(documents.createdAt), asc(documents.id)],
      }),
      loadNumberedDocuments(db, assemblyId),
    ]);
  // The items that carry a postponed document's title keep it, and so do
  // those of a withdrawn one that keeps its number.
  const withdrawn = numbered.filter((document) => document.withdrawn);
  const publicDocuments = [...documentRows, ...postponedRows, ...withdrawn];
  const keptRows = visibleAgendaItems(allAgendaRows, publicDocuments);
  const hiddenTitles = hiddenTitleItemIds(keptRows, publicDocuments);
  const withdrawnItems = withdrawnAgendaItemIds(keptRows, withdrawn);
  const agendaRows = keptRows.map((row) =>
    hiddenTitles.has(row.id)
      ? { ...row, title: "", description: null, titleHidden: true }
      : withdrawnItems.has(row.id)
        ? { ...row, withdrawn: true }
        : row,
  );
  return {
    agendaRows,
    documentRows,
    postponed: postponedRows,
    agenda: buildAgendaTree(agendaRows, documentRows),
  };
}
