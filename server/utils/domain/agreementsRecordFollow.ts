import { logError } from "../core/logger";
import type { LiveMessage } from "../live/notify";
import { regenerateAgreementsRecord } from "./agreementsRecord";

/**
 * Keeps each assembly's acta de acuerdos (./agreementsRecord.ts) in step
 * with its votes: every committed change that may touch what it says (a
 * vote, a decision, a document, the agenda, the assembly) writes it again
 * after a quiet spell, so a burst of votes writes it once. Its own writing
 * (`agreements_record_updated`) comes back here and is skipped: it would only
 * find the text the same. One app container (as the live hub), so the timers
 * live in memory. The plugin (server/plugins/agreements-record.ts) only
 * subscribes onAgreementsRecordMessage to the live hub and calls
 * stopAgreementsRecordFollow on close (ARQ-41), as assembly-packages.ts does
 * with the package service.
 */

/** What may change an agreement. */
const RECORD_ENTITIES = new Set<LiveMessage["entityType"]>([
  "assembly",
  "agenda_item",
  "document",
  "vote",
  "decision",
]);

/** The quiet spell before writing. */
const REGENERATE_DELAY_MS = 1_500;

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** Assemblies being written now, and those changed meanwhile. */
const running = new Set<string>();
const again = new Set<string>();

function schedule(assemblyId: string): void {
  clearTimeout(timers.get(assemblyId));
  const timer = setTimeout(() => {
    timers.delete(assemblyId);
    void run(assemblyId);
  }, REGENERATE_DELAY_MS);
  timer.unref?.();
  timers.set(assemblyId, timer);
}

async function run(assemblyId: string): Promise<void> {
  if (running.has(assemblyId)) {
    again.add(assemblyId);
    return;
  }
  running.add(assemblyId);
  try {
    await regenerateAgreementsRecord(assemblyId);
  } catch (error) {
    logError("agreementsRecord.regenerate", error);
  } finally {
    running.delete(assemblyId);
    if (again.delete(assemblyId)) schedule(assemblyId);
  }
}

/** The record's own writing, which changes no agreement. */
const OWN_TYPE = "agreements_record_updated";

/** A live message: schedules the writing of its assembly's acta if it may change it. */
export function onAgreementsRecordMessage(message: LiveMessage): void {
  if (!RECORD_ENTITIES.has(message.entityType)) return;
  if (message.type === OWN_TYPE) return;
  schedule(message.assemblyId);
}

/** Drops the writings scheduled and not started (the server is closing). */
export function stopAgreementsRecordFollow(): void {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
}
