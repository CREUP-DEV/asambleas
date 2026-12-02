import { z } from "zod/v4";
import { LOCALE_CODES } from "../../constants/locales";

/**
 * PUT /api/me/locale: the language the account uses, which its emails
 * follow. `onlyIfUnset` stores it only when the account has none yet (the
 * first visit signed in), so it never overrides a language chosen on
 * another device.
 */
export const accountLocaleBodySchema = z.strictObject({
  locale: z.enum(LOCALE_CODES),
  onlyIfUnset: z.boolean().optional(),
});

export type AccountLocaleBody = z.output<typeof accountLocaleBodySchema>;
