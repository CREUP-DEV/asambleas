import { subscribeToAll } from "../utils/live/hub";
import {
  onAgreementsRecordMessage,
  stopAgreementsRecordFollow,
} from "../utils/domain/agreementsRecordFollow";

/**
 * Keeps each assembly's acta de acuerdos in step with its votes: wiring
 * only, the debounce and the writing live in
 * server/utils/domain/agreementsRecordFollow.ts (ARQ-41).
 */
export default defineNitroPlugin((nitroApp) => {
  // No DATABASE_URL guard (ARQ-44): this plugin reaches server/db, which
  // throws at boot without it (requireDatabaseUrl), so a guard never ran.
  const unsubscribe = subscribeToAll(onAgreementsRecordMessage);
  nitroApp.hooks.hook("close", () => {
    unsubscribe();
    stopAgreementsRecordFollow();
  });
});
