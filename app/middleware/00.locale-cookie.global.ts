import { cookieLocaleRedirect, LOCALE_COOKIE_AT_LOAD } from "./-session";

/**
 * A link without a language prefix (shared in a group, typed by hand) opens
 * in the language the person chose, not in Spanish (SEG-13). Only on the
 * first navigation of a page load, with the cookie as it was before
 * @nuxtjs/i18n rewrote it (plugins/locale-cookie.client.ts); later links
 * inside the app are already prefixed. Runs before auth.global.ts, so the
 * login page it may send to is in that language too. `redirectOn` stays
 * "root": the browser's language alone never moves anyone.
 */
export default defineNuxtRouteMiddleware((to) => {
  if (import.meta.server) return;
  const atLoad = useState<string | null>(LOCALE_COOKIE_AT_LOAD, () => null);
  const cookie = atLoad.value;
  if (cookie === null) return;
  atLoad.value = null;

  const nuxtApp = useNuxtApp();
  const target = cookieLocaleRedirect({
    path: to.path,
    cookie,
    localeCodes: nuxtApp.$i18n.localeCodes.value,
    defaultLocale: nuxtApp.$i18n.defaultLocale,
  });
  if (!target) return;
  // i18n wrote the path's language over it as the page loaded.
  nuxtApp.$i18n.setLocaleCookie(target);
  const localePath = useLocalePath();
  return navigateTo(
    localePath({ path: to.path, query: to.query, hash: to.hash }, target),
    { replace: true },
  );
});
