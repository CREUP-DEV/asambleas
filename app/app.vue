<script setup lang="ts">
import { htmlLangFor, uiLocaleFor } from "~/composables/locale/-uiLocale";

const { t, locale } = useI18n();

const currentUiLocale = computed(() => uiLocaleFor(locale.value));
const htmlLang = computed(() => htmlLangFor(locale.value));

// The toast region's label («Notificaciones (F8)») comes from Nuxt UI's
// locale (`toaster.viewport`), through UApp's `locale` below.

useHead({
  htmlAttrs: {
    lang: htmlLang,
    // The label of a block that starts a new page (main.css, cx-page-break).
    style: () =>
      `--cx-page-break-label: ${JSON.stringify(t("common.content.pageBreak"))}`,
  },
});
</script>

<template>
  <UApp :locale="currentUiLocale">
    <NuxtLoadingIndicator color="var(--ui-primary)" :height="2" />
    <NuxtRouteAnnouncer />
    <!-- Here rather than in the layout, so pages without one (projection,
         print) show it too while an Admin acts as another account. -->
    <ShellImpersonationBanner />
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>
