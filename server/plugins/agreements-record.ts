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
  if (!process.env.DATABASE_URL) return;
  const unsubscribe = subscribeToAll(onAgreementsRecordMessage);
  nitroApp.hooks.hook("close", () => {
    unsubscribe();
    stopAgreementsRecordFollow();
  });
});
