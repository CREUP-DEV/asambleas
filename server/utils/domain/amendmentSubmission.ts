import { fail } from "../core/http";
import { and, eq } from "drizzle-orm";
import { db } from "../../db";
import type { Tx } from "../../db/types";
import { amendmentPositions, amendments } from "../../db/schema";
import type { AdmissionStatus } from "../../../shared/constants/domain";
import { AMENDMENT_WITHDRAW_MAIN_AUTHOR_REASON } from "../../../shared/constants/errorReasons";
import type { AmendmentDto } from "../../../shared/types/api";
import {
  amendmentCodePrefix,
  formatAmendmentCode,
} from "../../../shared/utils/amendmentCode";
import {
  amendmentWindow,
  isLateSubmission,
} from "../../../shared/utils/calendar";
import { actsFor, canModerate, canReviewAmendments, type Actor } from "./actor";
import { loadMilestones, shareLockAssembly } from "./documents";
import { recordEvent } from "./events";
import {
  authorsApproval,
  numberingToKeep,
  submissionLate,
} from "./reviewState";
import {
  readMeta,
  REPLACED_SOURCES_WITHDRAW_MESSAGE,
  replacesSourcesNow,
  type StoredAmendmentMeta,
  transactedSourceIds,
  unique,
  WITHDRAW_MAIN_AUTHOR_MESSAGE,
  withdrawNeedsMesa,
} from "./amendmentRules";
import {
  type AmendmentContext,
  assertAmendable,
  assertNotFinal,
  loadAmendment,
  type LoadedAmendment,
  loadedMainAuthor,
} from "./amendmentContext";
import {
  findCompetitors,
  lockAmendments,
  lockDocument,
  lockedCompetitors,
  lockOpenSources,
  lockParties,
} from "./amendmentLocks";
import { closeDependents, replaceSources } from "./amendmentClosing";
import { amendmentDto } from "./amendmentDtos";
import { codePrefixOf, numberAmendments } from "./amendmentNumbering";

/**
 * Submitting and withdrawing an amendment (part of amendments.ts, MAN-11).
 */

export async function submitAmendment(
  ctx: AmendmentContext,
): Promise<AmendmentDto> {
  const { actor, amendment, document, now } = ctx;
  if (!ctx.isAuthor) fail(403, "Solo los autores pueden presentar la enmienda");
  if (amendment.status !== "draft")
    fail(409, "La enmienda ya se ha presentado");
  assertAmendable(ctx);

  const transactional = amendment.kind === "transactional";
  const privileged = canModerate(actor) || canReviewAmendments(actor);
  if (
    !transactional &&
    !privileged &&
    ctx.window.opensAt &&
    now < ctx.window.opensAt
  ) {
    fail(409, "El plazo de enmiendas todavía no está abierto");
  }

  const meta = readMeta(amendment);
  // The main author presents it: it drives memberSeq and the code.
  const presentingId = loadedMainAuthor(amendment);
  const presenting = amendment.authors.find(
    (author) => author.memberId === presentingId,
  );
  if (!transactional && !presenting)
    fail(422, "Indica el miembro que presenta la enmienda");

  const afterCorrection = amendment.correctionRequestedAt !== null;
  await db.transaction(async (tx) => {
    // A member's amendment is judged late against the deadline in force
    // when it commits, not the one read before (ENM-10): an extension that
    // commits first is seen here, and one that commits later finds it
    // presented (clearLateOnExtension). PUT .../calendar holds the assembly
    // NO KEY UPDATE, so the share lock waits for it; updateDocument holds
    // the document. Assembly before document ("Row locks"). A transactional
    // is never late.
    if (!transactional) await shareLockAssembly(tx, ctx.assembly.id);
    const lockedDocument = await lockDocument(tx, document.id);
    let payload: Record<string, unknown>;
    let updated: { id: string }[];
    // A transactional the Mesa presents in session needs no check: it is
    // validated, admitted and published at once.
    let instant = false;
    let replace: Pick<
      Parameters<typeof replaceSources>[1],
      "sources" | "competitors"
    > | null = null;
    // Presenting again clears the correction the Secretaría asked for.
    const review = {
      submittedAt: now,
      submittedByUserId: actor.user.id,
      correctionNote: null,
      correctionRequestedAt: null,
    };

    if (transactional) {
      // As on creation: published, open sources, locked with the
      // transactional in one ordered pass.
      const sourceIds = amendment.sources.map((source) => source.sourceId);
      const competitors = await findCompetitors(
        tx,
        document.id,
        amendment.id,
        sourceIds,
      );
      const locked = await lockOpenSources(
        tx,
        document.id,
        sourceIds,
        [amendment.id, ...competitors.ids],
        true,
      );
      // Presented by a member, it waits for the main authors of what it
      // replaces and then for the Secretaría (reviewState).
      instant = canModerate(actor);
      updated = await tx
        .update(amendments)
        .set({
          ...review,
          status: "submitted",
          late: false,
          ...instantReview(instant, actor, now),
          // Who presented it, when a member does (proposingPresenterOf).
          ...(!instant && actor.memberId
            ? {
                meta: {
                  ...meta,
                  proposerMemberId: actor.memberId,
                } as StoredAmendmentMeta,
              }
            : {}),
        })
        .where(
          and(eq(amendments.id, amendment.id), eq(amendments.status, "draft")),
        )
        .returning({ id: amendments.id });
      const parties = await lockParties(tx, [amendment.id], "share");
      const approval = authorsApproval({
        kind: "transactional",
        acceptances: parties,
      });
      // Presented by the Mesa and already accepted by everyone: it replaces
      // its sources at once.
      if (instant && approval === "accepted") {
        replace = {
          sources: sourceIds.map((id) => locked.get(id)!),
          competitors: lockedCompetitors(competitors, locked.values()),
        };
      }
      payload = {
        code: amendment.code,
        late: false,
        admission: instant ? "admitted" : "pending",
        ...(!instant && approval !== "accepted" ? { awaitsAuthors: true } : {}),
      };
    } else {
      // Numbered here, on presentation (numberAmendments, below). One sent
      // back for correction keeps its number and, while its main author's
      // prefix is the same, its code; otherwise it takes the next of the
      // new prefix, and the old code stays taken.
      const prefix =
        (await codePrefixOf(tx, presenting!.memberId)) ??
        amendmentCodePrefix(presenting!.member);
      const kept = numberingToKeep(amendment, prefix);
      const number = kept.number;
      const memberSeq = kept.memberSeq;
      const code =
        memberSeq === null ? null : formatAmendmentCode(prefix, memberSeq);
      const late = await submittedLateUnderLock(tx, {
        assemblyId: ctx.assembly.id,
        document: lockedDocument,
        amendment,
        now,
      });
      // Never admitted here: the Secretaría validates it first (and admits
      // it if on time); a late one also waits for the Mesa.
      updated = await tx
        .update(amendments)
        .set({
          ...review,
          status: "submitted",
          number,
          memberSeq,
          code,
          late,
          admission: "pending",
          validatedAt: null,
          validatedByUserId: null,
          publishedAt: null,
          meta: {
            ...meta,
            presentingMemberId: presenting!.memberId,
          } as StoredAmendmentMeta,
        })
        .where(
          and(eq(amendments.id, amendment.id), eq(amendments.status, "draft")),
        )
        .returning({ id: amendments.id });
      payload = { number, code, late, admission: "pending" };
    }
    if (updated.length === 0) fail(409, "La enmienda ya se ha presentado");
    if (afterCorrection) payload.afterCorrection = true;
    // Numbered on presentation, every kind; the event records what it got,
    // so the number stays taken whatever becomes of the amendment.
    await numberAmendments(tx, document.id, [amendment.id]);
    const [numbered] = await tx
      .select({ number: amendments.number, code: amendments.code })
      .from(amendments)
      .where(eq(amendments.id, amendment.id));
    payload.code = numbered?.code ?? null;
    if (!transactional) payload.number = numbered?.number ?? null;

    await tx
      .insert(amendmentPositions)
      .values({ amendmentId: amendment.id, position: "pending" })
      .onConflictDoNothing();
    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: document.id,
      entityType: "amendment",
      entityId: amendment.id,
      type: "amendment_submitted",
      payload,
      actor,
    });
    if (instant) {
      await recordEvent(tx, {
        assemblyId: ctx.assembly.id,
        documentId: document.id,
        entityType: "amendment",
        entityId: amendment.id,
        type: "amendment_validated",
        payload: { publish: true, admission: "admitted", method: "mesa" },
        actor,
      });
    }
    if (replace) {
      await replaceSources(tx, {
        assemblyId: ctx.assembly.id,
        documentId: document.id,
        actor,
        now,
        transactional: { id: amendment.id, code: numbered?.code ?? null },
        ...replace,
      });
    }
  });

  return amendmentDto(ctx, amendment.id);
}

/**
 * Whether a member's amendment presented now is late, judged against the
 * deadline in force when the presentation commits (ENM-10): the dates of
 * the document row under submitAmendment's lock and the assembly's
 * milestones read in the same transaction, not the window read before it.
 * One sent back for correction keeps the timing of its first presentation
 * (submissionLate).
 */
export async function submittedLateUnderLock(
  tx: Tx,
  input: {
    assemblyId: string;
    document: {
      amendmentsOpenAt: Date | null;
      amendmentsCloseAt: Date | null;
    };
    amendment: { late: boolean; correctionRequestedAt: Date | null };
    now: Date;
  },
): Promise<boolean> {
  const window = amendmentWindow(
    input.document,
    await loadMilestones(tx, input.assemblyId),
  );
  return submissionLate(input.amendment, isLateSubmission(window, input.now));
}

/**
 * Review fields of a transactional presented by the Mesa (`instant`):
 * validated, admitted and published at once. Otherwise it waits for the
 * Secretaría like any other amendment.
 */
export function instantReview(instant: boolean, actor: Actor, now: Date) {
  return {
    admission: (instant ? "admitted" : "pending") as AdmissionStatus,
    validatedAt: instant ? now : null,
    validatedByUserId: instant ? actor.user.id : null,
    publishedAt: instant ? now : null,
  };
}

/**
 * The main author withdraws its presented, undecided amendment, or the Mesa
 * does it for them; a co-author may not (403 amendment_withdraw_main_author,
 * user's decision of 2026-12-11). A transactional is withdrawn by its own
 * main author, not by the parties (the main authors of what it groups),
 * and one with no authors (the Mesa's) only by the Mesa. The pending
 * transactionals over it are closed
 * (closeTransactionalsOver). A transactional that already replaced other
 * members' amendments is the Mesa's to withdraw (withdrawNeedsMesa),
 * checked again once it is locked: the last acceptance may have put it in
 * force meanwhile. The withdrawal of a transactional in force (validated and
 * accepted by every main author, whoever withdraws it; replacesSourcesNow)
 * records `replacedSources` and `replacedSourceIds` when some of its sources
 * are `transacted` (transactedSourceIds): those stay so, and their authors
 * are told (news.ts, isNewsEvent). The Mesa's withdrawal or lapse from the
 * console (recordAmendmentOutcome) records it the same way.
 */
export async function withdrawAmendment(
  ctx: AmendmentContext,
): Promise<AmendmentDto> {
  const { actor, amendment, now } = ctx;
  const moderate = canModerate(actor);
  if (!ctx.isAuthor && !moderate) {
    fail(403, "Solo los autores o la Mesa pueden retirar la enmienda");
  }
  // Only the main author withdraws (user's decision of 2026-12-11, UXM-14):
  // a co-author asks it, or the Mesa. Read again under the lock, since the
  // Secretaría may change who presents it meanwhile.
  const refuseCoauthor = (row: LoadedAmendment | undefined) => {
    const main = row ? loadedMainAuthor(row) : null;
    if (!moderate && !(main && actsFor(actor, [main]))) {
      fail(403, WITHDRAW_MAIN_AUTHOR_MESSAGE, {
        reason: AMENDMENT_WITHDRAW_MAIN_AUTHOR_REASON,
      });
    }
  };
  refuseCoauthor(amendment);
  if (amendment.status !== "submitted") {
    fail(409, "Solo se pueden retirar enmiendas presentadas y sin decidir");
  }
  assertNotFinal(ctx);
  const needsMesa = (
    validatedAt: Date | null,
    acceptances: Pick<
      LoadedAmendment["acceptances"][number],
      "role" | "memberId" | "decision"
    >[],
  ) =>
    !moderate &&
    withdrawNeedsMesa({
      authorsApproval: authorsApproval({ kind: amendment.kind, acceptances }),
      validatedAt,
      actorMemberId: actor.memberId,
      acceptances: acceptances.filter((party) => party.role === "author"),
    });
  if (needsMesa(amendment.validatedAt, amendment.acceptances)) {
    fail(409, REPLACED_SOURCES_WITHDRAW_MESSAGE);
  }

  await db.transaction(async (tx) => {
    await lockDocument(tx, ctx.document.id, "share");
    // The amendment and the transactionals over it, in one ordered pass:
    // withdrawing it closes them.
    const dependents = await findCompetitors(tx, ctx.document.id, null, [
      amendment.id,
    ]);
    // Its own sources too, to tell which of them it replaced.
    const sourceIds =
      amendment.kind === "transactional"
        ? amendment.sources.map((source) => source.sourceId)
        : [];
    const locked = await lockAmendments(
      tx,
      ctx.document.id,
      unique([amendment.id, ...dependents.ids, ...sourceIds]),
    );
    if (!moderate) refuseCoauthor(await loadAmendment(tx, amendment.id));
    let replacedSourceIds: string[] = [];
    if (amendment.kind === "transactional") {
      const row = locked.find((entry) => entry.id === amendment.id);
      const parties = await lockParties(tx, [amendment.id], "share");
      if (row && needsMesa(row.validatedAt, parties)) {
        fail(409, REPLACED_SOURCES_WITHDRAW_MESSAGE);
      }
      if (
        row !== undefined &&
        replacesSourcesNow(amendment.kind, row.validatedAt, parties)
      ) {
        replacedSourceIds = transactedSourceIds(sourceIds, locked);
      }
    }
    const updated = await tx
      .update(amendments)
      .set({ status: "withdrawn", decidedAt: now })
      .where(
        and(
          eq(amendments.id, amendment.id),
          eq(amendments.status, "submitted"),
        ),
      )
      .returning({ id: amendments.id });
    if (updated.length === 0) fail(409, "La enmienda ya está decidida");
    await recordEvent(tx, {
      assemblyId: ctx.assembly.id,
      documentId: ctx.document.id,
      entityType: "amendment",
      entityId: amendment.id,
      type: "amendment_withdrawn",
      payload: {
        by: ctx.isAuthor ? "author" : "moderator",
        ...(replacedSourceIds.length > 0
          ? { replacedSources: true, replacedSourceIds }
          : {}),
      },
      actor,
    });
    await closeDependents(tx, ctx, dependents, locked, [
      { id: amendment.id, code: amendment.code, status: "withdrawn" },
    ]);
  });

  return amendmentDto(ctx, amendment.id);
}
