import { isLocaleCode, LOCALE_COOKIE_KEY } from "~~/shared/constants/locales";
import { isProjectionPath } from "~/composables/shell/newVersion";

/**
 * The projection is in Spanish only (ACC-7). @nuxtjs/i18n writes the
 * language cookie on every load, so opening it would turn the language of
 * whoever opened it to Spanish the next time they land on '/'. This plugin
 * runs before i18n's (`enforce: "pre"`), notes the cookie, and puts it back
 * once the app is mounted, or deletes it when there was none.
 */
export default defineNuxtPlugin({
  name: "projection-locale",
  enforce: "pre",
  setup(nuxtApp) {
    if (!isProjectionPath(window.location.pathname)) return;
    const chosen = useCookie<string | null>(LOCALE_COOKIE_KEY).value ?? null;
    nuxtApp.hook("app:mounted", () => {
      if (isLocaleCode(chosen)) {
        nuxtApp.$i18n.setLocaleCookie(chosen);
        return;
      }
      void nuxtApp.runWithContext(() => {
        useCookie(LOCALE_COOKIE_KEY, { path: "/" }).value = null;
      });
    });
  },
});
