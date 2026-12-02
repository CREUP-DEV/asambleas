import { defineEventHandler, setResponseStatus } from "h3";
import { storeAccountLocale } from "../../utils/auth/accountLocale";
import { readBodyWith } from "../../utils/core/http";
import { requireActor } from "../../utils/domain/actor";
import { throwMutationError } from "../../utils/errors";
import { accountLocaleBodySchema } from "~~/shared/utils/schemas/accountLocale";

/**
 * The language the account uses the platform in, which its emails follow:
 * sent when it switches language, and once with `onlyIfUnset` when an
 * account with none opens the platform. Nothing is written while an Admin
 * acts as the account (storeAccountLocale). Answers 204 either way.
 */
export default defineEventHandler(async (event): Promise<null> => {
  const actor = await requireActor(event);
  const body = await readBodyWith(event, accountLocaleBodySchema);
  try {
    await storeAccountLocale(actor, body.locale, {
      onlyIfUnset: body.onlyIfUnset,
    });
  } catch (error) {
    throwMutationError("me.locale", error, event);
  }
  setResponseStatus(event, 204);
  return null;
});
