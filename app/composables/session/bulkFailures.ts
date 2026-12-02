import type { BulkOutcomeFailure } from "~~/shared/types/api";
import { errorKeyCandidates, STATUS_KEYS } from "../api/useApi";

/**
 * Why one amendment of a bulk outcome (POST .../amendments/assent and
 * .../lapse) was left out, as an i18n key: the refusal's `messageKey`, or
 * its reason's key, the first the locale has, else its status's, the same
 * keys and order `useApi().notifyError` words a whole request with. Never
 * the server's `message`, a Spanish diagnostic. Pure, so it is unit-tested
 * (bulkFailures.test.ts).
 */
export function bulkFailureKey(
  failure: Pick<BulkOutcomeFailure, "status" | "reason" | "messageKey">,
  has: (key: string) => boolean,
): string {
  const key = errorKeyCandidates({
    status: failure.status,
    reason: failure.reason,
    reasons: [],
    messageKey: failure.messageKey,
    data: {},
  }).find(has);
  return key ?? STATUS_KEYS[failure.status] ?? "common.errors.unknown";
}
