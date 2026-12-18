import type { Ref } from "vue";
import type { AssemblyDto, HeadcountsDto } from "~~/shared/types/api";
import { DEFAULT_ASSEMBLY_SETTINGS } from "~~/shared/constants/domain";
import { formatMoment } from "~/utils/format";
import { liveAttendance } from "~/components/live-view/-attendance";

/**
 * The Mesa's latest headcount on the projection's header, and the
 * majorities it gives, for transparency: «41 de 45 presentes · Hay quórum ·
 * Mayoría absoluta: 23 · …», only while the assembly is in session.
 */
export function useProjectionAttendance(options: {
  headcounts: Readonly<Ref<HeadcountsDto | null | undefined>>;
  assembly: Readonly<Ref<AssemblyDto | null | undefined>>;
  /** The app's shared clock (useAppNow). */
  now: Readonly<Ref<number>>;
}) {
  const { headcounts, assembly, now } = options;
  const { t, locale } = useI18n();

  /** The Mesa's latest headcount and the majorities it gives. */
  const attendance = computed(() =>
    liveAttendance(headcounts.value, {
      ...DEFAULT_ASSEMBLY_SETTINGS,
      ...assembly.value?.settings,
    }),
  );
  const attendanceLine = computed(() => {
    const value = attendance.value;
    if (!value || assembly.value?.status !== "in_session") return null;
    const parts: string[] = [];
    // A count from another day (Europe/Madrid) says when it was taken: its
    // majorities may no longer match the room.
    const taken = formatMoment(value.latest.takenAt, {
      locale: locale.value,
      now: now.value,
    });
    // Worded as the final vote's dialog words it (session.vote.countMoment),
    // with "ayer, 18:45" or "16 nov 2026, 18:45" from formatMoment.
    if (!taken.today && taken.text) {
      parts.push(t("session.vote.countMoment", { moment: taken.text }));
    }
    parts.push(
      t("projection.attendance.present", {
        present: value.latest.present,
        eligible: value.latest.eligible,
      }),
      value.latest.quorum
        ? t("session.headcount.quorum")
        : t("session.headcount.noQuorum"),
    );
    if (value.majorities) {
      parts.push(
        t("projection.attendance.absolute", {
          count: value.majorities.absolute,
        }),
        t("projection.attendance.twoThirds", {
          count: value.majorities.twoThirds,
        }),
      );
    }
    return parts.join(" · ");
  });

  return { attendance, attendanceLine };
}
