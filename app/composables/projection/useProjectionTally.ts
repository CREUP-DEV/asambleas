import type { Ref } from "vue";
import type { LiveTally, LiveTallyDto } from "~~/shared/types/api";
import { LIVE_TALLY_TTL_MS } from "~~/shared/constants/assembly";
import { liveTallyCast, liveTallyRows } from "~/components/live-view/-model";

/** A read of the projection screen (as the room, for a Mesa account). */
export type ProjectionRead = <T>(
  url: string,
  signal?: AbortSignal,
) => Promise<T>;

/**
 * A secret vote the Mesa is counting, on the projection (user's decisions
 * of 2026-11-18 and 2026-11-19): announced once the Mesa picks how the room
 * follows it, with what is voted and its question, and either the count
 * growing ballot by ballot or a line saying the result comes at the end.
 * Each change arrives on the stream (`tally`, through `onTally`) until the
 * vote is recorded, when its result takes over. A projection that opens
 * mid-count, or gets its stream back (`readTally`), reads the last one; the
 * server ends a count no console repeats (LIVE_TALLY_TTL_MS), so one left
 * by a closed console does not stay.
 *
 * What the count is about and its question need the room's amendments and
 * agenda: useProjectionVote words them.
 */
export function useProjectionTally(options: {
  read: ProjectionRead;
  assemblyUrl: Readonly<Ref<string>>;
}) {
  const { read, assemblyUrl } = options;
  const { t } = useI18n();

  const tally = ref<LiveTally | null>(null);
  /** Counts the stream's events: a read that one overtook is dropped. */
  let tallyEvents = 0;
  /** When this page last got a count (its own clock, not the server's). */
  let tallySeenAt = 0;
  function setTally(next: LiveTally | null): void {
    tally.value = next;
    if (next) tallySeenAt = Date.now();
  }
  function onTally(dto: LiveTallyDto): void {
    tallyEvents += 1;
    setTally(dto.tally);
  }
  async function readTally(): Promise<void> {
    const before = tallyEvents;
    try {
      const dto = await read<LiveTallyDto | null>(
        `${assemblyUrl.value}/live-tally`,
      );
      if (tallyEvents === before) setTally(dto?.tally ?? null);
    } catch {
      // The next ballot brings it.
    }
  }
  onMounted(() => void readTally());
  // A count nobody sends again ends here too, should its end never arrive.
  useIntervalFn(() => {
    if (tally.value && Date.now() - tallySeenAt > LIVE_TALLY_TTL_MS) {
      tally.value = null;
    }
  }, 5_000);
  const tallyRows = computed(() => liveTallyRows(tally.value));
  const tallyCast = computed(() => liveTallyCast(tally.value));
  /**
   * How the count is decided: the majority, or in an election its rule and
   * posts («Mayoría absoluta y segunda vuelta · 1 puesto(s)»).
   */
  const tallyRule = computed(() => {
    const value = tally.value;
    if (!value) return "";
    return value.election
      ? t("amendment.vote.election.ruleLine", {
          rule: t(`session.election.rules.${value.election.rule}`),
          posts: value.election.posts,
        })
      : t(`session.enums.majority.${value.majority}`);
  });
  /** «Votación secreta», or «Recuento de la elección» for an election. */
  const tallyTitle = computed(() =>
    tally.value?.election
      ? t("projection.tally.electionTitle")
      : t("projection.tally.title"),
  );

  return {
    tally,
    tallyRows,
    tallyCast,
    tallyRule,
    tallyTitle,
    onTally,
    readTally,
  };
}
