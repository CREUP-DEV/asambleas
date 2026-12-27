<script setup lang="ts">
import { safeRedirectPath } from "~/middleware/-session";
import { copyToClipboard, isInAppBrowser } from "~/utils/inAppBrowser";

const { t } = useI18n();
const { signInWithGoogle } = useAuth();
const route = useRoute();
const localePath = useLocalePath();
const isSigningIn = ref(false);

/** Where Google sends back to: a path of this site, never another host. */
const redirectPath = computed(
  () => safeRedirectPath(route.query.redirect) ?? localePath("/"),
);

/**
 * Messages of the sign-in refusals better-auth sends back here as
 * `?error=<code>` (SIGN_IN_ERROR_CODES in server/utils/auth/auth.ts). Any
 * other code (Google cancelled, an expired state) gets the general one.
 * `error_description` is never shown: it is untranslated server text.
 */
const SIGN_IN_ERROR_KEYS: Readonly<Record<string, string>> = {
  access_revoked: "auth.signInErrors.accessRevoked",
  identity_conflict: "auth.signInErrors.identityConflict",
  sign_in_unavailable: "auth.signInErrors.unavailable",
};

const signInError = computed(() => {
  const raw = route.query.error;
  const code = Array.isArray(raw) ? raw[0] : raw;
  if (typeof code !== "string" || !code.trim()) return null;
  // Own keys only: `?error=constructor` must not reach the prototype.
  const key = Object.hasOwn(SIGN_IN_ERROR_KEYS, code)
    ? SIGN_IN_ERROR_KEYS[code]
    : undefined;
  return t(key ?? "auth.signInErrors.generic");
});

/**
 * Google refuses to sign in from a browser built into another app (a link
 * opened from a Telegram or Instagram group): one notice says to open the
 * page in Chrome or Safari, shows its address, redirect included, to be
 * selected by hand, and copies it. The copy says whether it really copied
 * (copyToClipboard), since such a browser may block the clipboard. The
 * Google button stays, since the detection is only a hint (SEG-12).
 */
const inAppBrowser = ref(false);
const pageLink = ref("");
onMounted(() => {
  inAppBrowser.value = isInAppBrowser(navigator.userAgent);
  pageLink.value = window.location.href;
});

const toast = useToast();

async function copyPageLink(): Promise<void> {
  const copied = await copyToClipboard(window.location.href);
  toast.add(
    copied
      ? {
          title: t("auth.inAppBrowser.copied"),
          color: "success",
          icon: "i-lucide-clipboard-check",
        }
      : {
          title: t("auth.inAppBrowser.copyFailed"),
          color: "warning",
          icon: "i-lucide-circle-alert",
        },
  );
}

const handleGoogleSignIn = async () => {
  if (isSigningIn.value) {
    return;
  }

  isSigningIn.value = true;

  try {
    await signInWithGoogle(redirectPath.value);
  } finally {
    isSigningIn.value = false;
  }
};

definePageMeta({
  layout: false,
});

// No layout, so no titleTemplate: the tab names the app itself, and follows
// the language when it changes (E-005).
useHead({
  title: () => `${t("auth.signIn")} | ${t("shell.appName")}`,
});
</script>

<template>
  <main
    class="flex min-h-dvh items-center justify-center bg-elevated px-4 py-8"
  >
    <UCard class="w-full max-w-sm">
      <template #header>
        <div class="flex flex-col items-center gap-2">
          <UIcon name="i-lucide-list-ordered" class="size-10 text-primary" />
          <h1 class="text-2xl font-bold text-primary">
            {{ t("app.title") }}
          </h1>
        </div>
      </template>

      <div class="flex flex-col items-center gap-4">
        <p class="text-sm text-muted">
          {{ t("app.description") }}
        </p>
        <UAlert
          v-if="signInError"
          role="alert"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          :title="t('auth.signInErrors.title')"
          :description="signInError"
        />
        <UAlert
          v-if="inAppBrowser"
          color="neutral"
          variant="subtle"
          icon="i-lucide-external-link"
          :title="t('auth.inAppBrowser.title')"
          :actions="[
            {
              label: t('auth.inAppBrowser.copy'),
              icon: 'i-lucide-link',
              color: 'neutral',
              variant: 'outline',
              onClick: () => {
                void copyPageLink();
              },
            },
          ]"
        >
          <template #description>
            <p>{{ t("auth.inAppBrowser.description") }}</p>
            <p
              v-if="pageLink"
              class="mt-1 font-mono text-xs break-all select-all"
            >
              {{ pageLink }}
            </p>
          </template>
        </UAlert>
        <UButton
          icon="i-local-brand-google"
          :label="t('auth.signInWithGoogle')"
          size="lg"
          :loading="isSigningIn"
          block
          @click="handleGoogleSignIn"
        />
        <p class="text-center text-xs text-muted">
          {{ t("auth.signInAccountHint") }}
        </p>
      </div>
    </UCard>
  </main>
</template>
