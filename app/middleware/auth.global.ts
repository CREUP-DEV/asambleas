import {
  isLoginPath,
  localeOfPath,
  safeRedirectPath,
  sessionFailureAction,
  shouldCheckSession,
  startBackgroundSessionCheck,
} from "./-session";
import type { SessionDto } from "~~/shared/types/api";

/** The background check of a verified session, one at a time (NAV-6). */
const backgroundCheck = { inFlight: false };

/**
 * Every page but the login page needs a session. Only a 401 from GET
 * /api/auth/session sends to the login page (of the language the page was
 * in); a network error, a 429 or a 5xx lets the navigation through and
 * leaves the last verdict as it was, so a lost request on the venue's
 * Wi-Fi or a deployment never signs anyone out.
 */
export default defineNuxtRouteMiddleware(async (to, from) => {
  const sessionVerified = useState("session-verified", () => false);
  const lastCheckedAt = useState<number>("session-last-checked", () => 0);
  const nuxtApp = useNuxtApp();
  const localePath = useLocalePath();
  const locale = localeOfPath(
    to.path,
    nuxtApp.$i18n.localeCodes.value,
    nuxtApp.$i18n.defaultLocale,
  );

  const fetchSession = () => readFetch<SessionDto>("/api/auth/session");

  if (isLoginPath(to.path)) {
    // A refused sign-in comes back here with `?error=`: show it.
    if (to.query.error !== undefined) return;
    // Someone already signed in goes where they were headed. Always asks
    // the server, since signing out does not reset the cached verdict.
    try {
      const session = await fetchSession();
      if (!session?.user) return;
    } catch (error) {
      if (sessionFailureAction(error) === "redirect") {
        sessionVerified.value = false;
        lastCheckedAt.value = 0;
      }
      return;
    }
    return navigateTo(
      safeRedirectPath(to.query.redirect) ?? localePath("/", locale),
      { replace: true },
    );
  }

  if (
    !shouldCheckSession({
      client: import.meta.client,
      verified: sessionVerified.value,
      lastCheckedAt: lastCheckedAt.value,
      now: Date.now(),
      toPath: to.path,
      fromPath: from?.path,
    })
  ) {
    return;
  }

  // A session this client already verified is checked again without
  // holding the navigation (NAV-6, startBackgroundSessionCheck): a 401
  // then sends to the login page from wherever the person is by then.
  if (import.meta.client && sessionVerified.value) {
    startBackgroundSessionCheck({
      state: backgroundCheck,
      check: fetchSession,
      lastCheckedAt,
      now: Date.now(),
      onExpired: () => {
        sessionVerified.value = false;
        lastCheckedAt.value = 0;
        const current = nuxtApp.$router.currentRoute.value;
        if (isLoginPath(current.path)) return;
        const currentLocale = localeOfPath(
          current.path,
          nuxtApp.$i18n.localeCodes.value,
          nuxtApp.$i18n.defaultLocale,
        );
        void nuxtApp.runWithContext(() =>
          navigateTo(
            localePath(
              {
                path: "/login",
                query:
                  current.fullPath !== "/"
                    ? { redirect: current.fullPath }
                    : undefined,
              },
              currentLocale,
            ),
          ),
        );
      },
    });
    const { fetchPermissions, loaded } = usePermissions();
    if (!loaded.value) await fetchPermissions();
    return;
  }

  // The first load asks for the session and the permissions at once: in a
  // single-page app both round trips happen in the browser, before the page
  // shows, and one after the other they doubled the blank screen on the
  // venue's Wi-Fi. A 401 on /api/me leaves useMe unloaded, so nothing of a
  // dead session survives the redirect below.
  const { fetchPermissions, loaded } = usePermissions();
  const permissions = loaded.value ? null : fetchPermissions();

  try {
    await fetchSession();
  } catch (error) {
    if (sessionFailureAction(error) === "keep") {
      await permissions;
      return;
    }
    sessionVerified.value = false;
    lastCheckedAt.value = 0;
    return navigateTo(
      localePath(
        {
          path: "/login",
          query: to.fullPath !== "/" ? { redirect: to.fullPath } : undefined,
        },
        locale,
      ),
    );
  }
  sessionVerified.value = true;
  lastCheckedAt.value = Date.now();

  // useMe keeps what it had on transient failures and never throws.
  await permissions;
});
