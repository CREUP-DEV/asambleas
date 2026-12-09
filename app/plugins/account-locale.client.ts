import {
  accountLocaleStorageKey,
  canStoreAccountLocale,
  registerAccountLocaleSender,
} from "~/composables/locale/accountLocale";
import { isProjectionPath } from "~/composables/shell/newVersion";
import { isLocaleCode } from "~~/shared/constants/locales";

/**
 * Keeps the account's language on the server (users.locale), which its
 * emails follow (user's decision of 2026-12-02):
 * - every switch in the language menu sends it (rememberAccountLocale);
 * - the first time an account opens the platform in this browser, the
 *   language it reads it in is sent with `onlyIfUnset`, so an account that
 *   never chose one gets the one it uses, and one chosen elsewhere stays.
 * Never while an Admin acts as another account, and silent on failure.
 * Never from the projection, which is always in Spanish.
 */
export default defineNuxtPlugin((nuxtApp) => {
  const api = useApi();
  const { me } = useMe();

  function send(locale: string, onlyIfUnset: boolean): Promise<boolean> {
    if (!isLocaleCode(locale) || !canStoreAccountLocale(me.value)) {
      return Promise.resolve(false);
    }
    return api
      .send("/api/me/locale", {
        method: "PUT",
        body: { locale, onlyIfUnset },
        keepalive: true,
      })
      .then(
        () => true,
        () => false,
      );
  }

  registerAccountLocaleSender((locale, options) => {
    void send(locale, options.onlyIfUnset);
  });

  function readSent(key: string): boolean {
    try {
      return window.localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  }

  function markSent(key: string): void {
    try {
      window.localStorage.setItem(key, "1");
    } catch {
      // Private mode or blocked storage: it is sent again next time.
    }
  }

  nuxtApp.hook("app:mounted", () => {
    watch(
      () => me.value?.id ?? null,
      async (id) => {
        if (!id || !canStoreAccountLocale(me.value)) return;
        // The projection is always in Spanish (ACC-7): never the account's
        // choice.
        if (isProjectionPath(nuxtApp.$router.currentRoute.value.path)) return;
        const key = accountLocaleStorageKey(id);
        if (readSent(key)) return;
        const locale = String(nuxtApp.$i18n.locale.value);
        if (await send(locale, true)) markSent(key);
      },
      { immediate: true },
    );
  });
});
