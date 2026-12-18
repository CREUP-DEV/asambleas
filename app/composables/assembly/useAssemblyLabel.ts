import { toLocaleCode } from "~~/shared/constants/locales";
import { formatAssemblyOrdinal } from "~~/shared/utils/assemblyName";

/**
 * Names an assembly in the UI language («80.ª AGO», «80th AGO», «80a AGO»,
 * «80. AGO»). Every screen that shows an assembly's short name goes through
 * it: the DTOs' `label` is the Spanish form, kept for official text and
 * stable sorting. Read inside a computed or a template, it follows a
 * language switch. An assembly still loading names nothing (""), so page
 * titles can drop it with `.filter(Boolean)`.
 */
export function useAssemblyLabel() {
  const { locale } = useI18n();
  return (
    assembly: { number: number; type: string } | null | undefined,
  ): string =>
    assembly ? formatAssemblyOrdinal(assembly, toLocaleCode(locale.value)) : "";
}
