/**
 * The `meta` of a `UTable` column shown from a width on: hidden below the
 * breakpoint, a table cell from it (M-107). Whole literals, so Tailwind sees
 * each class. Used by Usuarios and Miembros.
 */
const SHOWN_FROM = {
  sm: "hidden sm:table-cell",
  md: "hidden md:table-cell",
  lg: "hidden lg:table-cell",
  xl: "hidden xl:table-cell",
  "2xl": "hidden 2xl:table-cell",
} as const;

export type ColumnBreakpoint = keyof typeof SHOWN_FROM;

export function shownFromWidth(breakpoint: ColumnBreakpoint): {
  class: { th: string; td: string };
} {
  const shown = SHOWN_FROM[breakpoint];
  return { class: { th: shown, td: shown } };
}
