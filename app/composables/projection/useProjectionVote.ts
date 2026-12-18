import type { Ref } from "vue";
import type {
  AmendmentDto,
  DocumentDto,
  LiveStateDto,
  LiveTally,
  VoteDto,
} from "~~/shared/types/api";
import { alternativeLetter } from "~~/shared/utils/alternativesVote";
import { liveTallyGroupVote } from "~/composables/session/liveTally";
import type { SessionAgendaRow } from "~/composables/session/sessionModel";
import {
  liveAssentKey,
  liveBlocEntries,
  liveVoteAmendments,
  liveVoteCounts,
  liveVoteGroupSubject,
  liveVoteOutcome,
  liveVoteOutcomeText,
  liveVoteQuestion,
  liveVoteSubject,
  liveVoteSubjectText,
} from "~/components/live-view/-model";

/**
 * How the projection words the vote on screen and the secret vote being
 * counted (useProjectionTally), as the room reads them: what is voted, its
 * question, the counts and the headline of its result. A result the Mesa
 * puts on screen also ends any count still shown.
 */
export function useProjectionVote(options: {
  live: Readonly<Ref<LiveStateDto | null | undefined>>;
  vote: Readonly<Ref<VoteDto | null>>;
  amendments: Readonly<Ref<AmendmentDto[]>>;
  document: Readonly<Ref<DocumentDto | null | undefined>>;
  rows: Readonly<Ref<SessionAgendaRow[]>>;
  tally: Ref<LiveTally | null>;
  alternativesText: { optionName: (index: number) => string };
}) {
  const { live, vote, amendments, document, rows, tally, alternativesText } =
    options;
  const { t } = useI18n();

  // An agenda item's vote names the item as the room reads it, from the
  // room view's agenda (the item on screen is in it, with its title only
  // when the room may read it).
  const voteSubjectKind = computed(() =>
    vote.value
      ? liveVoteSubject(vote.value, {
          amendments: amendments.value,
          document: document.value ?? null,
          agenda: rows.value,
          // A decision vote names what it decided (user's decision of
          // 2026-11-21).
          decision: live.value?.voteDecision ?? null,
        })
      : null,
  );
  const voteSubject = computed(() =>
    vote.value?.blocAmendmentIds
      ? t("projection.vote.bloc", {
          codes: vote.value.blocAmendmentIds
            .map(
              (id) =>
                amendments.value.find((item) => item.id === id)?.code ?? "?",
            )
            .join(", "),
        })
      : voteAlternatives.value
        ? t("amendment.vote.alternatives.title")
        : voteSubjectKind.value
          ? liveVoteSubjectText(voteSubjectKind.value, t)
          : "",
  );
  /**
   * A vote between alternatives on screen (user's decisions of 2026-11-20):
   * each option's codes and votes, the winner marked; the headline names the
   * winner, or what the Mesa did when none won.
   */
  const voteAlternatives = computed(() => {
    const options = vote.value?.options;
    if (!options || options.length === 0) return null;
    const codeOf = (id: string) =>
      amendments.value.find((item) => item.id === id)?.code ?? "?";
    return options.map((option, index) => ({
      name: alternativesText.optionName(index),
      codes: option.amendmentIds.map(codeOf).join(", "),
      count: option.count,
      won: vote.value?.winningOption === index,
    }));
  });
  const electionText = useElectionText();
  /**
   * For or against, and its tone: a vote on admission by what it made of the
   * amendments, not by the vote's own result (SES-7).
   */
  const voteOutcome = computed(() =>
    vote.value
      ? liveVoteOutcome(vote.value.result, voteSubjectKind.value)
      : null,
  );
  const voteHeadline = computed(() => {
    const current = vote.value;
    if (!current) return "";
    if (current.election) return electionText.outcome(current.election);
    if (!voteAlternatives.value) {
      return voteOutcome.value ? liveVoteOutcomeText(voteOutcome.value, t) : "";
    }
    if (current.winningOption !== null) {
      return t("amendment.vote.alternatives.won", {
        letter: alternativeLetter(current.winningOption),
      });
    }
    return current.tieResolution === "no_effect"
      ? t("projection.vote.noEffect")
      : t("projection.vote.rejectedAll");
  });
  /**
   * A vote on admitting late amendments (user's decision of 2026-11-21): the
   * chips of the proposal it decided stay under its result, each saying
   * whether it was admitted, as they did on screen before the vote.
   */
  const voteAdmissionEntries = computed(() => {
    const decision = live.value?.voteDecision;
    if (voteSubjectKind.value?.kind !== "admission" || !decision) return [];
    return liveBlocEntries(
      decision.subjectIds,
      amendments.value,
      decision.kind === "admit_late" ? "admit" : "inadmit",
    );
  });
  /** What an agenda item's vote decided, unless the heading already says it. */
  const voteQuestion = computed(() =>
    vote.value && voteSubjectKind.value
      ? liveVoteQuestion(
          vote.value,
          voteSubjectKind.value,
          t("agenda.unlisted.inText"),
        )
      : null,
  );
  /** "Por asentimiento", or "Por unanimidad" when nobody objected. */
  const voteAssentKey = computed(() =>
    vote.value ? liveAssentKey(vote.value) : null,
  );

  const voteCounts = computed(() =>
    vote.value ? liveVoteCounts(vote.value) : [],
  );

  // A result the Mesa puts on screen ends any count still shown (a console
  // closed mid-count never ends its own), once the result is there to take
  // its place; the server forgets its copy when it projects a vote it
  // records. A console still counting sends it back.
  watch(
    () => vote.value?.id ?? null,
    (id, previous) => {
      if (id && id !== previous) tally.value = null;
    },
  );

  /** What the secret vote being counted is about, as the room reads it. */
  const tallySubjectKind = computed(() => {
    const subject = tally.value?.subject;
    return subject
      ? liveVoteSubject(
          { subjectType: subject.type, subjectId: subject.id },
          {
            amendments: amendments.value,
            document: document.value ?? null,
            agenda: rows.value,
          },
        )
      : null;
  });
  /**
   * The amendments a bloc or alternatives vote being counted puts to the
   * room, with the codes this screen reads (only published ones): the
   * console sends them by id (LiveTally.group), so they read in this
   * screen's language, never in the console's.
   */
  const tallyGroups = computed(() =>
    tally.value?.group
      ? liveVoteAmendments(
          liveTallyGroupVote(tally.value.group),
          amendments.value,
        )
      : null,
  );
  const tallySubject = computed(() => {
    const grouped = tallyGroups.value
      ? liveVoteGroupSubject(tallyGroups.value, t)
      : null;
    if (grouped) return grouped;
    return tallySubjectKind.value
      ? liveVoteSubjectText(tallySubjectKind.value, t)
      : null;
  });
  /**
   * Its question, unless the heading already says it or the room reads the
   * item without its title (the server drops it then too). Between
   * alternatives, each option with its amendments («Opción A: E1, E2 ·
   * Opción B: E3»), as the console's form sets them.
   */
  const tallyQuestion = computed(() => {
    const value = tally.value;
    const options = tallyGroups.value?.options;
    if (options) {
      return options
        .map((codes, index) => {
          const name = alternativesText.optionName(index);
          return codes.length > 0
            ? `${name}: ${codes.map((entry) => entry.code).join(", ")}`
            : name;
        })
        .join(" · ");
    }
    if (!value?.question) return null;
    const subject = value.subject;
    if (subject?.type === "agenda_item") {
      const row = rows.value.find((entry) => entry.item.id === subject.id);
      if (!row || row.item.titleHidden) return null;
    }
    return liveVoteQuestion(
      value,
      tallySubjectKind.value ?? { kind: "other" },
      t("agenda.unlisted.inText"),
    );
  });

  return {
    voteSubject,
    voteAlternatives,
    voteOutcome,
    voteHeadline,
    voteAdmissionEntries,
    voteQuestion,
    voteAssentKey,
    voteCounts,
    tallySubject,
    tallyQuestion,
  };
}
