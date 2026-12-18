import { computed, inject, type ComputedRef, type InjectionKey } from "vue";

/**
 * Whether a console section is on show, for content that costs to keep
 * drawn while nobody sees it (the consolidated text, MES-5). SessionFoldPanel
 * keeps its content mounted while folded on purpose (a half-written turn,
 * an open list survive), and SessionSideRail only fades and makes inert
 * its sections while folded into the strip; each says here whether its
 * sections show, and such content mounts only while both do.
 */
export const FOLD_OPEN: InjectionKey<Readonly<{ value: boolean }>> =
  Symbol("session-fold-open");
export const RAIL_EXPANDED: InjectionKey<Readonly<{ value: boolean }>> = Symbol(
  "session-rail-expanded",
);

/**
 * True while the enclosing fold is open and the side column (if any) is
 * open; outside either, they do not hide it.
 */
export function useSectionShown(): ComputedRef<boolean> {
  const open = inject(FOLD_OPEN, null);
  const expanded = inject(RAIL_EXPANDED, null);
  return computed(() => (open?.value ?? true) && (expanded?.value ?? true));
}
