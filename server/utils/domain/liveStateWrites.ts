import { and, eq, type SQL } from "drizzle-orm";
import { liveState } from "../../db/schema";
import type { LivePointerFields } from "~~/shared/utils/liveBloc";
import type { Actor } from "./actor";
import { recordEvent, type Executor } from "./events";

/**
 * The only module that writes the `live_state` row (ARQ-9; the guard is
 * liveStateWriters.test.ts). Each writer keeps its reads, its locks (in
 * the order of «Row locks», documents.ts: this module takes none) and the
 * effects its move calls for (applyOnScreenMarks and stampDebateStarted
 * after the PUT and writeLiveState), and goes through applyLiveChange for
 * the write and its events, whose payloads all come from liveChangedPayload.
 * Never import ./assemblies, ./documents, ./agendaWrites or ./speakers
 * here: they import this module.
 *
 * The foreign keys of the row (`onDelete: "set null"` on the agenda item
 * and the document) clear the pointer without a writer: that is why
 * `clearLiveDocument` and `repointSession` move it first, before a delete.
 */

/** Creates the live_state row when the session starts. Keeps an existing one. */
export async function ensureLiveState(
  executor: Executor,
  assemblyId: string,
  userId: string | null,
): Promise<void> {
  await executor
    .insert(liveState)
    .values({ assemblyId, updatedByUserId: userId })
    .onConflictDoNothing({ target: liveState.assemblyId });
}

/** The four ids the shorter payloads carry. */
type LiveIds = Pick<
  LivePointerFields,
  "agendaItemId" | "documentId" | "amendmentId" | "voteId"
>;

/**
 * What a `live_changed` says, by the writer that records it. The payloads
 * are stored, and the activity reads `changed`, `speakersVisible`, `recess`
 * and `speakingLimitSeconds` from them (activity.ts), so each kind keeps the
 * shape it was first written with, field order included
 * (liveChangedPayloads.test.ts pins them):
 *
 * - `room`: the Mesa's PUT (updateLiveState): the pointer, without the
 *   bloc's options and purpose when null, and the room's own fields;
 * - `pointer`: a vote put on or taken off the screen, a document deleted
 *   (writeLiveState): the seven pointer fields with their nulls;
 * - `recessEnded`: the session stops during a recess (endRecess);
 * - `repointed`: an item deleted or folded from under the screen
 *   (repointSession): the four ids;
 * - `speakersHidden`: the assembly closes with the turns shown
 *   (closeSpeakingTurns): the four ids and the visibility.
 */
export type LiveChange =
  | {
      kind: "room";
      changed: string[];
      next: LivePointerFields & { speakersVisible: boolean };
      recess: boolean;
      /** Only when the default limit changes. */
      speakingLimitSeconds?: number;
    }
  | { kind: "pointer"; changed: string[]; next: LivePointerFields }
  | { kind: "recessEnded" }
  | { kind: "repointed"; ids: LiveIds }
  | { kind: "speakersHidden"; ids: LiveIds };

/** The `live_changed` payload of a change: ids only, never the message. */
export function liveChangedPayload(
  change: LiveChange,
): Record<string, unknown> {
  switch (change.kind) {
    case "room": {
      const { next } = change;
      return {
        changed: change.changed,
        agendaItemId: next.agendaItemId,
        documentId: next.documentId,
        amendmentId: next.amendmentId,
        amendmentBloc: next.amendmentBloc,
        ...(next.amendmentBlocOptions
          ? { amendmentBlocOptions: next.amendmentBlocOptions }
          : {}),
        ...(next.amendmentBlocPurpose
          ? { amendmentBlocPurpose: next.amendmentBlocPurpose }
          : {}),
        voteId: next.voteId,
        speakersVisible: next.speakersVisible,
        recess: change.recess,
        ...(change.speakingLimitSeconds !== undefined
          ? { speakingLimitSeconds: change.speakingLimitSeconds }
          : {}),
      };
    }
    case "pointer":
      return { changed: change.changed, ...change.next };
    case "recessEnded":
      return { changed: ["recess"], recess: false };
    case "repointed":
      return {
        changed: ["agendaItemId"],
        agendaItemId: change.ids.agendaItemId,
        documentId: change.ids.documentId,
        amendmentId: change.ids.amendmentId,
        voteId: change.ids.voteId,
      };
    case "speakersHidden":
      return {
        changed: ["speakersVisible"],
        agendaItemId: change.ids.agendaItemId,
        documentId: change.ids.documentId,
        amendmentId: change.ids.amendmentId,
        voteId: change.ids.voteId,
        speakersVisible: false,
      };
  }
}

type LiveStateInsert = Omit<typeof liveState.$inferInsert, "assemblyId">;
/** A column takes its value or SQL (`updatedAt: sql\`now()\``), as in a set. */
type LiveStateValues = {
  [K in keyof LiveStateInsert]?: LiveStateInsert[K] | SQL;
};
type LiveStateRow = typeof liveState.$inferSelect;

/**
 * Writes the live_state row of an assembly and records `live_changed`
 * (liveChangedPayload), then `speakers_visibility_changed` when given. The
 * caller holds the locks and has checked that something changes; with
 * `onlyIf`, the row is written only when it holds, and nothing is recorded
 * otherwise. Answers whether it wrote.
 *
 * - `upsert`: inserts the row, or updates it with the same values (the PUT,
 *   which may run before the row exists);
 * - `set`: updates the row, when there is one.
 *
 * `change` may read the row as written (`onlyIf` only): the turns hidden
 * at the close name the pointer they leave.
 */
export async function applyLiveChange(
  tx: Executor,
  input: {
    assemblyId: string;
    actor: Actor;
    write: { upsert: LiveStateValues } | { set: LiveStateValues; onlyIf?: SQL };
    change: LiveChange | ((row: LiveStateRow) => LiveChange);
    /** `speakers_visibility_changed`, after `live_changed`. */
    speakersVisibility?: { visible: boolean; reason?: string };
  },
): Promise<boolean> {
  const { assemblyId, write } = input;
  let row: LiveStateRow | undefined;
  if ("upsert" in write) {
    await tx
      .insert(liveState)
      .values({ assemblyId, ...write.upsert })
      .onConflictDoUpdate({ target: liveState.assemblyId, set: write.upsert });
  } else {
    const query = tx
      .update(liveState)
      .set(write.set)
      .where(
        write.onlyIf
          ? and(eq(liveState.assemblyId, assemblyId), write.onlyIf)
          : eq(liveState.assemblyId, assemblyId),
      );
    if (write.onlyIf) {
      [row] = await query.returning();
      if (!row) return false;
    } else {
      await query;
    }
  }
  const change =
    typeof input.change === "function"
      ? row
        ? input.change(row)
        : null
      : input.change;
  if (!change) return false;
  await recordEvent(tx, {
    assemblyId,
    entityType: "live",
    entityId: assemblyId,
    type: "live_changed",
    payload: liveChangedPayload(change),
    actor: input.actor,
  });
  if (input.speakersVisibility) {
    await recordEvent(tx, {
      assemblyId,
      entityType: "speakers",
      entityId: assemblyId,
      type: "speakers_visibility_changed",
      payload: input.speakersVisibility,
      actor: input.actor,
    });
  }
  return true;
}
