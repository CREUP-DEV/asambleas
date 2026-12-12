import type { MaybeRefOrGetter } from "vue";
import { type ScrollFadeWhen, scrollFadeClass } from "./-scrollFade";

/**
 * The fade classes for a row that scrolls sideways (`-scrollFade.ts`):
 * its edges are measured once it mounts, as it scrolls, and whenever the
 * row or what it holds changes size (a badge arriving widens the row
 * without resizing its box). Until then it reads as scrolled to the start.
 */
export function useScrollFade(
  row: MaybeRefOrGetter<HTMLElement | null | undefined>,
  when: ScrollFadeWhen = "phone",
) {
  const element = computed(() => toValue(row) ?? null);
  const { arrivedState, measure } = useScroll(element);
  const content = computed(
    () => (element.value?.firstElementChild as HTMLElement | null) ?? null,
  );
  useResizeObserver([element, content], () => measure());
  return computed(() => scrollFadeClass(arrivedState, when));
}
