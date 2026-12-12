import { LOCALE_COOKIE_KEY } from "~~/shared/constants/locales";
import { LOCALE_COOKIE_AT_LOAD } from "~/middleware/-session";

/**
 * Notes the language cookie as the page loads, before @nuxtjs/i18n rewrites
 * it to the language of the path (`enforce: "pre"`, as projection-locale
 * does). The middleware 00.locale-cookie.global.ts reads it on the first
 * navigation, so a link without a prefix opens in the language the person
 * chose (SEG-13).
 */
export default defineNuxtPlugin({
  name: "locale-cookie",
  enforce: "pre",
  setup() {
    const chosen = useCookie<string | null>(LOCALE_COOKIE_KEY).value ?? null;
    useState<string | null>(LOCALE_COOKIE_AT_LOAD, () => chosen);
  },
});
