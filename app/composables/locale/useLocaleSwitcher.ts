import type { DropdownMenuItem } from "@nuxt/ui";
import {
  isLocaleCode,
  LOCALE_DEFINITIONS,
  type LocaleCode,
} from "~~/shared/constants/locales";

type LocaleItem = {
  value: LocaleCode;
  label: string;
  icon: string;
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

export const useLocaleSwitcher = () => {
  const { locale, locales, setLocaleCookie } = useI18n();
  const switchLocalePath = useSwitchLocalePath();
  const route = useRoute();

  const localeItems = computed<LocaleItem[]>(() =>
    LOCALE_DEFINITIONS.map((entry) => ({
      value: entry.code,
      label: nativeLocaleName(locales.value, entry.code),
      icon: entry.icon,
    })),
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
