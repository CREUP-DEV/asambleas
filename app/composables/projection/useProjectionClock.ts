import type { Ref } from "vue";
import type { LiveStateDto } from "~~/shared/types/api";
import { formatMoment, formatTime } from "~/utils/format";

/**
 * The projection's clock, and when a recess the Mesa called ends: at what
 * time and how many minutes are left. From the app's shared clock
 * (useAppNow), which ticks right after every minute boundary.
 */
export function useProjectionClock(options: {
  now: Readonly<Ref<number>>;
  recess: Readonly<Ref<LiveStateDto["recess"] | null | undefined>>;
}) {
  const { now, recess } = options;
  const { t, locale } = useI18n();

  const clock = computed(() => formatTime(now.value, { locale: locale.value }));

  /** "17:30", or with its day when it is not today. */
  const recessResumes = computed(() => {
    const until = recess.value?.until;
    return until
      ? formatMoment(until, { locale: locale.value, now: now.value }).text
      : null;
  });
  /**
   * The minutes left, whole and never more than are left (the shared clock
   * ticks each minute); once the time comes, that it resumes shortly.
   */
  const recessLeft = computed(() => {
    const until = recess.value?.until;
    if (!until) return null;
    const left = new Date(until).getTime() - now.value;
    if (left <= 60_000) return t("projection.recess.soon");
    const minutes = Math.floor(left / 60_000);
    return t("projection.recess.minutesLeft", { count: minutes }, minutes);
  });
  /** The same whole minutes, for the template to put in digit cells. */
  const recessMinutesLeft = computed(() => {
    const until = recess.value?.until;
    if (!until) return null;
    const left = new Date(until).getTime() - now.value;
    return left <= 60_000 ? null : Math.floor(left / 60_000);
  });

  return { clock, recessResumes, recessLeft, recessMinutesLeft };
}
