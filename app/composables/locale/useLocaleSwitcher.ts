import type { DropdownMenuItem } from "@nuxt/ui";
import {
  isLocaleCode,
  LOCALE_DEFINITIONS,
  type LocaleCode,
} from "~~/shared/constants/locales";
import { rememberAccountLocale } from "~/composables/locale/accountLocale";

export type LocaleItem = {
  value: LocaleCode;
  label: string;
  icon: string;
  /**
   * The BCP 47 tag of the language named (`lang` on its name), so a screen
   * reader says «Euskara» in Basque, not in the interface's language.
   */
  language: string;
};

/**
 * A language's name in that language ("Español", "English"), as nuxt.config
 * declares it, so anyone finds their own language whatever the UI shows.
 */
export function nativeLocaleName(
  locales: readonly { code: string; name?: string }[],
  code: LocaleCode,
): string {
  return locales.find((entry) => entry.code === code)?.name ?? code;
}

/** The platform's languages, each named in itself and tagged with its own `lang`. */
export function localeItemsOf(
  locales: readonly { code: string; name?: string }[],
): LocaleItem[] {
  return LOCALE_DEFINITIONS.map((entry) => ({
    value: entry.code,
    label: nativeLocaleName(locales, entry.code),
    icon: entry.icon,
    language: entry.language,
  }));
}

export const useLocaleSwitcher = () => {
  const { locale, locales, setLocaleCookie } = useI18n();
  const switchLocalePath = useSwitchLocalePath();
  const route = useRoute();

  const localeItems = computed<LocaleItem[]>(() =>
    localeItemsOf(locales.value),
  );

  const switchToLocale = (newLocale: string) => {
    if (!isLocaleCode(newLocale) || newLocale === locale.value) return;

    setLocaleCookie(newLocale);
    rememberAccountLocale(newLocale);

    const targetPath = switchLocalePath(newLocale);
    if (!targetPath || targetPath === route.fullPath) return;

    void navigateTo(targetPath);
  };

  const currentLocale = computed(() => {
    return (
      localeItems.value.find((item) => item.value === locale.value) ??
      localeItems.value[0]
    );
  });

  const localeMenuItems = computed<DropdownMenuItem[][]>(() => [
    localeItems.value.map((item) => ({
      label: item.label,
      icon: item.icon,
      // For a `#item-label` slot to tag the name (nothing renders it yet).
      language: item.language,
      type: "checkbox",
      checked: item.value === locale.value,
      onSelect: () => switchToLocale(item.value),
    })),
  ]);

  return {
    currentLocale,
    localeItems,
    localeMenuItems,
    switchToLocale,
  };
};
