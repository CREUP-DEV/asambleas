<script setup lang="ts">
import { voteTextKey } from "~~/shared/utils/votes";
import { alternativeLetter } from "~~/shared/utils/alternativesVote";
import type { TimelineItem } from "@nuxt/ui";
import {
  PROPONENT_POSITIONS,
  type DecisionKind,
  type ProponentPosition,
  type RelationKind,
} from "~~/shared/constants/domain";
import type { DecisionDto, EventDto, MemberRef } from "~~/shared/types/api";
import { authorsChangeSide } from "~~/shared/utils/amendmentAuthors";
import {
  FINAL_VOTE_ANNULLED_REASON,
  FINAL_VOTE_LAPSE_REASON,
} from "~~/shared/utils/finalVoteGate";
import {
  annulledVoteIds,
  voteCountsById,
  voteCountsOf,
  type VoteCounts,
} from "./-history";

/**
 * Immutable history of one amendment (GET .../amendments/{id}/history) as a
 * timeline. It reloads when `version` changes (see amendmentHistoryVersion).
 * Admission decisions show how they were taken; with `decisionsUrl`, a vote's
 * counts and the decision note are looked up in the assembly's decisions.
 *
 * On a transactional, each answer of a main author names who answered, and
 * one the Mesa recorded in the room says so ("La Mesa, en nombre de CEUM,
 * la ha aceptado"; the event's actor is then the Mesa). A transactional
 * closed by a main author's rejection says so instead of "Retirada". One
 * closed on its own because an amendment it groups was settled says so too
 * ("closedBySources"), and one that lapsed because another transactional
 * replaced the same amendments names it.
 * An amendment a transactional replaced names it ("La sustituye T2"), and a
 * relation names the other amendment ("Incompatible con 5 · UGR 1").
 * An answer of the document's main presenter that the Mesa recorded on its
 * behalf says so ("La Mesa, en nombre de CEUM, la aceptó"). Events carry
 * only the member's id: `members` (the transactional's parties, the
 * authors and the document's presenters) names it, and `labelOf` names the
 * amendments they point to. A correction of who presents it names the
 * members before and after, who may no longer be among `members`: the
 * member list is then read once (the generic "CEA" for a viewer who does
 * not see the CEA offices). What an Admin did while acting as an account
 * says so to that account and to Admins (`impersonatedBy`).
 */
const props = withDefaults(
  defineProps<{
    /** URL of the amendment: .../amendments/{id}. */
    url: string;
    version?: string;
    /** GET /api/assemblies/{assembly}/decisions, for admission vote counts. */
    decisionsUrl?: string;
    /** Members the events may name by id (parties, authors, presenters). */
    members?: MemberRef[];
    /**
     * Names another amendment of the document ("T2", "12 · CEUM 4"), or
     * null when the viewer does not see it (the event's code is used).
     */
    labelOf?: (id: string) => string | null;
  }>(),
  {
    version: undefined,
    decisionsUrl: undefined,
    members: () => [],
    labelOf: undefined,
  },
);

const { t, te, locale } = useI18n();
const api = useApi();
const { isAdmin } = useMe();
const titleId = useId();

const events = ref<EventDto[]>([]);
const loading = ref(false);
const failed = ref(false);
let request = 0;

/** Admission decisions by id, as GET .../decisions returns them. */
const decisionsById = shallowRef(new Map<string, DecisionDto>());
/** Decision ids already looked up, so a missing one is not fetched again. */
const lookedUp = new Set<string>();

function admissionDecisionId(event: EventDto): string | null {
  if (
    event.type !== "amendment_admitted" &&
    event.type !== "amendment_inadmissible"
  ) {
    return null;
  }
  return text(event.payload?.decisionId);
}

async function loadDecisions(list: EventDto[]): Promise<void> {
  const url = props.decisionsUrl;
  if (!url) return;
  const missing = list
    .map(admissionDecisionId)
    .filter((id): id is string => id !== null && !lookedUp.has(id));
  if (missing.length === 0) return;
  missing.forEach((id) => lookedUp.add(id));
  try {
    const decisions = await api.get<DecisionDto[]>(url);
    // Merge: an older response resolving last must not drop newer decisions.
    decisionsById.value = new Map([
      ...decisionsById.value,
      ...decisions.map((decision) => [decision.id, decision] as const),
    ]);
  } catch {
    // Method and result come with the event; counts are a bonus.
    missing.forEach((id) => lookedUp.delete(id));
  }
}

/**
 * Every member, inactive ones included (the `all` list, under its shared
 * key, ARQ-23), read when an event names members the amendment may no
 * longer have (amendment_authors_changed). A failed read leaves the entry
 * saying who changed it and when; the names are a bonus.
 */
const allMembersList = useMembers("all", { immediate: false });
const allMembers = computed<MemberRef[]>(() => allMembersList.data.value ?? []);

function loadMembers(list: EventDto[]): Promise<void> {
  if (!list.some((event) => event.type === "amendment_authors_changed")) {
    return Promise.resolve();
  }
  return allMembersList.load();
}

async function load(): Promise<void> {
  const current = ++request;
  loading.value = true;
  failed.value = false;
  try {
    const result = await api.get<EventDto[]>(`${props.url}/history`);
    if (current === request) {
      events.value = result;
      void loadDecisions(result);
      void loadMembers(result);
    }
  } catch {
    if (current === request) failed.value = true;
  } finally {
    if (current === request) loading.value = false;
  }
}

onMounted(load);
watch(() => [props.url, props.version], load);

const ICONS: Record<string, string> = {
  amendment_created: "i-lucide-file-plus",
  amendment_updated: "i-lucide-pencil",
  amendment_submitted: "i-lucide-send",
  amendment_validated: "i-lucide-badge-check",
  amendment_validation_undone: "i-lucide-badge-x",
  amendment_published: "i-lucide-eye",
  amendment_correction_requested: "i-lucide-message-square-warning",
  amendment_reclassified: "i-lucide-tags",
  amendment_authors_changed: "i-lucide-user-pen",
  amendment_admitted: "i-lucide-badge-check",
  amendment_inadmissible: "i-lucide-ban",
  amendment_late_cleared: "i-lucide-calendar-clock",
  amendment_withdrawn: "i-lucide-undo-2",
  amendment_lapsed: "i-lucide-hourglass",
  amendment_transacted: "i-lucide-git-merge",
  amendment_approved: "i-lucide-circle-check",
  amendment_rejected: "i-lucide-circle-x",
  amendment_vote_without_effect: "i-lucide-scale",
  amendment_reopened: "i-lucide-rotate-ccw",
  position_changed: "i-lucide-message-square",
  acceptance_recorded: "i-lucide-handshake",
  relation_created: "i-lucide-link-2",
  relation_deleted: "i-lucide-unlink",
};

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** The acronym of a member an event names by id, when it can be told. */
function memberAcronym(event: EventDto, id: string | null): string | null {
  if (!id) return null;
  if (event.actorMember?.id === id) return event.actorMember.acronym;
  return (
    props.members.find((member) => member.id === id)?.acronym ??
    allMembers.value.find((member) => member.id === id)?.acronym ??
    // The generic "CEA" may stand for an area no longer among `members`.
    genericExecutiveAcronym(id)
  );
}

/** "CEUM (principal), UGR": one side of a correction of who presents it. */
function authorsSide(event: EventDto, side: unknown): string | null {
  const named = authorsChangeSide(side, (id) => memberAcronym(event, id));
  if (!named) return null;
  const [first, ...rest] = named.names;
  return [
    named.main
      ? t("amendment.authorsChange.mainAuthor", { member: first })
      : first,
    ...rest,
  ].join(", ");
}

/** A transactional closed because a main author rejected it. */
function closedByRejection(event: EventDto): boolean {
  return (
    event.type === "amendment_withdrawn" &&
    event.payload?.by === "author_rejection"
  );
}

/**
 * A transactional closed on its own because an amendment it groups was
 * settled (decided, withdrawn, lapsed, incorporated) or replaced by another
 * transactional before it went through.
 */
function closedBySources(event: EventDto): boolean {
  return (
    event.type === "amendment_withdrawn" &&
    event.payload?.by === "sources_closed"
  );
}

/**
 * A transactional back on its way by itself: the amendment whose settling
 * had closed it was reopened before the final vote.
 */
function restoredBySources(event: EventDto): boolean {
  return (
    event.type === "amendment_reopened" &&
    event.payload?.reason === "source_reopened"
  );
}

/** A transactional that lapsed because another one replaced its amendments. */
function lapsedBySources(event: EventDto): boolean {
  return (
    event.type === "amendment_lapsed" &&
    event.payload?.reason === "sources_transacted"
  );
}

/**
 * How an event names another amendment: its label in the document when the
 * list has it, else the code the event recorded ("T2"), else null.
 */
function amendmentName(id: string | null, code: string | null): string | null {
  if (id && props.labelOf) {
    const label = props.labelOf(id);
    if (label) return label;
  }
  return code;
}

/**
 * A transactional's answer the Mesa recorded for a party: "La Mesa, en
 * nombre de UGR, la ha rechazado". `byMesa` comes from the event itself, so
 * it says who acted then, whatever the accounts' links are now.
 */
function partyAnswer(
  event: EventDto,
  memberId: string | null,
  decision: string,
  byMesa: boolean,
): string | null {
  const member = memberAcronym(event, memberId);
  if (!member) return null;
  return byMesa
    ? t(`amendment.acceptances.answersByMesa.${decision}`, { member })
    : t(`amendment.acceptances.answers.${decision}`, { member });
}

/** Relations whose two sides read differently ("Depende de" / "Condiciona a"). */
const ONE_WAY_RELATIONS: readonly string[] = [
  "depends_on",
  "consequence_of",
  "subsumed_by",
] satisfies RelationKind[];

/**
 * "Incompatible con 5 · UGR 1": the relation as read from this amendment's
 * side, and the other amendment when the viewer sees it. A removal recorded
 * before removals carried their side takes it from when the relation was
 * added; when it still cannot be told, a one-way relation names no other
 * amendment rather than read backwards.
 */
function relationDetail(payload: Record<string, unknown>): string | null {
  const kind = text(payload.kind);
  if (!kind) return null;
  const relationId = text(payload.relationId);
  const direction =
    text(payload.direction) ??
    (relationId
      ? text(
          events.value.find(
            (other) =>
              other.type === "relation_created" &&
              other.payload?.relationId === relationId,
          )?.payload?.direction,
        )
      : null);
  if (!direction && ONE_WAY_RELATIONS.includes(kind)) {
    return t(`amendment.relations.kinds.${kind}`);
  }
  const relation = t(
    direction === "to"
      ? `amendment.relations.inverse.${kind}`
      : `amendment.relations.kinds.${kind}`,
  );
  const other = amendmentName(text(payload.otherId), null);
  return other ? `${relation} ${other}` : relation;
}

function isPosition(value: string | null): value is ProponentPosition {
  return (PROPONENT_POSITIONS as readonly string[]).includes(value ?? "");
}

/**
 * The main presenter's answer. When the Mesa recorded it on the
 * presenter's behalf (`by: "moderator"`), that is said in full, also when it
 * set the answer back to none ("pending"); so is the answer a formal
 * amendment gets by itself (`by: "auto"`), whose actor only made it
 * answerable; otherwise the event's actor already says who answered.
 * Hidden positions come with an empty payload, and an unknown value is left
 * out rather than shown raw.
 */
function positionDetail(payload: Record<string, unknown>): string | null {
  const position = text(payload.position);
  if (!isPosition(position)) return null;
  if (payload.by === "auto") {
    return position === "accept"
      ? t("amendment.position.answerAuto")
      : t("amendment.position.answerAutoCleared");
  }
  const memberId = text(payload.memberId);
  const member =
    (memberId
      ? ((() => {
          const found = props.members.find((item) => item.id === memberId);
          return found ? memberSpokenName(found) : null;
        })() ?? genericExecutiveAcronym(memberId))
      : null) ?? t("amendment.position.thePresenter");
  // A presenter that presented the transactional itself: that was its
  // answer (user's decision of 2026-11-21).
  if (payload.reason === "proposed" && position === "accept") {
    return t("amendment.position.answerProposed", { member });
  }
  if (payload.by !== "moderator") {
    return t(`amendment.position.options.${position}`);
  }
  return t(`amendment.position.answersByMesa.${position}`, { member });
}

type AdmissionMotion = Extract<DecisionKind, "admit_late" | "inadmission">;

/**
 * The motion an admission vote was on. A defeated vote applies the opposite
 * outcome (a failed vote to declare an amendment inadmissible admits it), so
 * the event type alone does not say what was voted: the decision does, and
 * without it the motion is the event's outcome, flipped when the vote failed.
 */
function admissionMotion(
  type: EventDto["type"],
  decision: DecisionDto | undefined,
  result: string | null,
): AdmissionMotion {
  if (decision?.kind === "admit_late" || decision?.kind === "inadmission") {
    return decision.kind;
  }
  const admitted = type === "amendment_admitted";
  // As the server does: only a carried vote keeps the motion's own outcome.
  const failed = result !== null && result !== "approved";
  const motionWasAdmit = failed ? !admitted : admitted;
  return motionWasAdmit ? "admit_late" : "inadmission";
}

/**
 * "By assent · note", or for a vote "Vote to declare it inadmissible ·
 * Defeated · 10 in favour, 20 against, 3 abstentions · note": a vote names
 * its motion, so a defeated one does not read as contradicting the outcome.
 */
function admissionDetail(
  type: EventDto["type"],
  payload: Record<string, unknown>,
): string | null {
  const method = text(payload.method);
  const decisionId = text(payload.decisionId);
  const decision = decisionId ? decisionsById.value.get(decisionId) : undefined;
  const vote = decision?.vote ?? null;
  const result = vote?.result ?? text(payload.voteResult);
  const voted = method === "vote" || result !== null;
  const parts = [
    voted
      ? t(
          `amendment.history.admissionMotion.${admissionMotion(type, decision, result)}`,
        )
      : method
        ? t(`amendment.history.admissionMethods.${method}`)
        : null,
    result ? t(`common.status.vote.${result}`) : null,
    vote && vote.method !== "assent"
      ? t(
          voteTextKey(
            vote.method,
            "amendment.vote.inline",
            "amendment.vote.inlineSecret",
          ),
          {
            inFavor: vote.inFavor,
            against: vote.against,
            abstentions: vote.abstentions,
            blank: vote.blank,
          },
        )
      : null,
    decision?.note?.trim() || null,
  ];
  return parts.filter(Boolean).join(" · ") || null;
}

/**
 * A vote between alternatives (user's decisions of 2026-11-20): the option
 * it was in and whether it won, or what the Mesa did when none did.
 */
function alternativesDetail(payload: Record<string, unknown>): string {
  if (payload.tieResolution === "reject_all") {
    return t("amendment.history.alternatives.rejectedAll");
  }
  if (payload.tieResolution === "no_effect") {
    return t("amendment.history.alternatives.noEffect");
  }
  const option = typeof payload.option === "number" ? payload.option : 0;
  const winner =
    typeof payload.winningOption === "number" ? payload.winningOption : null;
  const count =
    typeof payload.optionCount === "number" ? payload.optionCount : 0;
  if (winner === option && payload.winnerOutcome === "keep") {
    return t("amendment.history.alternatives.wonKeep", {
      option: alternativeLetter(option),
      count,
    });
  }
  return winner === option
    ? t("amendment.history.alternatives.won", {
        option: alternativeLetter(option),
        count,
      })
    : t("amendment.history.alternatives.lost", {
        option: alternativeLetter(option),
        count,
        winner: alternativeLetter(winner ?? 0),
      });
}

/** A vote on a bloc: how many it decided, with its counts. */
function blocDetail(payload: Record<string, unknown>): string {
  const count = (key: string) =>
    typeof payload[key] === "number" ? (payload[key] as number) : 0;
  return t("amendment.history.bloc", {
    count: count("blocSize"),
    inFavor: count("inFavor"),
    against: count("against"),
    abstentions: count("abstentions") + count("blank"),
  });
}

/**
 * The votes on record (SEG-10): a decision by vote says its counts, a vote
 * a later reopening annulled says so, and the reopening says the status it
 * left and the vote it annulled, with its counts.
 */
const annulledVotes = computed(() => annulledVoteIds(events.value));
const countsByVote = computed(() => voteCountsById(events.value));

function countsText(counts: VoteCounts): string {
  return t("amendment.vote.inline", { ...counts });
}

/** The counts of a decision by vote, marked when it was annulled later. */
function voteDetail(payload: Record<string, unknown>): string | null {
  const counts = voteCountsOf(payload);
  if (!counts) return null;
  const voteId = text(payload.voteId);
  return voteId && annulledVotes.value.has(voteId)
    ? `${countsText(counts)} · ${t("amendment.history.voteAnnulled")}`
    : countsText(counts);
}

/** What a reopening left behind: the status it had and the vote annulled. */
function reopenedDetail(payload: Record<string, unknown>): string | null {
  const previous = text(payload.previousStatus);
  const status =
    previous && te(`common.status.amendment.${previous}`)
      ? t("amendment.history.previousStatus", {
          status: t(`common.status.amendment.${previous}`),
        })
      : null;
  const voided = text(payload.voidedVoteId);
  const counts = voided ? countsByVote.value.get(voided) : undefined;
  const vote = voided
    ? counts
      ? t("amendment.history.voteAnnulledCounts", {
          counts: countsText(counts),
        })
      : t("amendment.history.voteAnnulled")
    : null;
  const lines = [status, vote].filter((line): line is string => line !== null);
  return lines.length > 0 ? lines.join(" · ") : null;
}

function detailOf(event: EventDto): string | null {
  const payload = event.payload ?? {};
  switch (event.type) {
    case "position_changed":
      return positionDetail(payload);
    case "acceptance_recorded": {
      const decision = text(payload.decision);
      if (!decision) return null;
      // Recorded by the Mesa for a main author: say so, and name it.
      const recordedFor = text(payload.recordedForMemberId);
      return (
        partyAnswer(event, recordedFor, decision, true) ??
        t(`common.status.acceptance.${decision}`)
      );
    }
    case "amendment_withdrawn": {
      if (closedBySources(event)) {
        const source = amendmentName(
          text(payload.sourceId),
          text(payload.sourceCode),
        );
        return source
          ? t("amendment.history.closedBySourcesDetail", { source })
          : text(payload.note);
      }
      if (!closedByRejection(event)) return text(payload.note);
      // The rejection came from someone acting for another member: the Mesa.
      const memberId = text(payload.memberId);
      return partyAnswer(
        event,
        memberId,
        "rejected",
        event.actorMember?.id !== memberId,
      );
    }
    case "amendment_reopened": {
      // Lapsed by the document's final vote, which was annulled (user's
      // decision of 2026-12-09): presented again, pending validation.
      if (payload.reason === FINAL_VOTE_ANNULLED_REASON) {
        return t("amendment.history.restoredByFinalVoteAnnulment");
      }
      if (!restoredBySources(event)) return reopenedDetail(payload);
      const source = amendmentName(
        text(payload.sourceId),
        text(payload.sourceCode),
      );
      return source
        ? t("amendment.history.restoredBySourcesDetail", { source })
        : reopenedDetail(payload);
    }
    case "amendment_lapsed": {
      // Never validated when the document's final vote was recorded (user's
      // decision of 2026-12-09).
      if (payload.reason === FINAL_VOTE_LAPSE_REASON) {
        return t("amendment.history.lapsedByFinalVote");
      }
      if (payload.reason === "sources_inadmissible") {
        const codes = Array.isArray(payload.sourceCodes)
          ? payload.sourceCodes.filter(
              (code): code is string => typeof code === "string",
            )
          : [];
        return t("amendment.history.lapsedByInadmission", {
          codes: codes.join(", "),
        });
      }
      if (!lapsedBySources(event)) return text(payload.note);
      const replacement = amendmentName(
        text(payload.transactionalId),
        text(payload.code),
      );
      return replacement
        ? t("amendment.history.lapsedBySources", { label: replacement })
        : t("amendment.history.lapsedBySourcesUnknown");
    }
    case "transactional_source_dropped": {
      const source = amendmentName(
        text(payload.sourceId),
        text(payload.sourceCode),
      );
      return source
        ? t("amendment.history.sourceDroppedDetail", { source })
        : null;
    }
    case "amendment_transacted": {
      const label = amendmentName(
        text(payload.transactionalId),
        text(payload.code),
      );
      return label ? t("amendment.history.replacedBy", { label }) : null;
    }
    case "amendment_reclassified": {
      const to = text(payload.to);
      return to === "formal" || to === "partial"
        ? t(`amendment.reclassify.changed.${to}`)
        : null;
    }
    case "amendment_authors_changed": {
      const code = text(payload.code);
      const previous = text(payload.previousCode);
      const codeChanged =
        code && previous
          ? t("amendment.authorsChange.codeChanged", {
              from: previous,
              to: code,
            })
          : null;
      const from = authorsSide(event, payload.from);
      const to = authorsSide(event, payload.to);
      if (!from || !to) return codeChanged;
      const members = t("amendment.authorsChange.changed", { from, to });
      return codeChanged ? `${members} ${codeChanged}` : members;
    }
    case "amendment_validated":
      return payload.publish === true
        ? t("amendment.history.validatedPublished")
        : null;
    case "amendment_validation_undone":
    case "amendment_correction_requested": {
      const lines = [
        event.type === "amendment_correction_requested" &&
        payload.afterValidation === true
          ? t("amendment.history.wasValidated")
          : null,
        payload.published === true ? t("amendment.history.wasPublished") : null,
        payload.positionReset === true
          ? t("amendment.history.positionReset")
          : null,
      ].filter((line): line is string => line !== null);
      return lines.length > 0 ? lines.join(" ") : null;
    }
    case "amendment_vote_without_effect":
      return alternativesDetail(payload);
    case "amendment_approved": {
      if (payload.alternatives === true) return alternativesDetail(payload);
      if (payload.bloc === true) return blocDetail(payload);
      const method = text(payload.method);
      // Accepted by the main presenter under the "incorporate" rule, or by
      // itself when it is formal.
      if (method === "proponent") {
        return payload.reason === "formal"
          ? t("amendment.history.byFormalRule")
          : t("amendment.history.byPresenter");
      }
      return (
        voteDetail(payload) ??
        (method ? t(`amendment.approvalMethods.${method}`) : null)
      );
    }
    case "amendment_rejected":
      if (payload.alternatives === true) return alternativesDetail(payload);
      if (payload.bloc === true) return blocDetail(payload);
      // A formal one its main presenter rejected: not debated by default.
      return payload.reason === "formal_rejected"
        ? t("amendment.history.rejectedFormalByPresenter")
        : voteDetail(payload);
    case "amendment_submitted":
      return payload.late === true ? t("amendment.late") : null;
    case "amendment_late_cleared":
      // Validated already, it was admitted as an on-time one would be.
      return payload.admitted === true
        ? t("amendment.history.lateClearedAdmitted")
        : null;
    case "amendment_admitted":
    case "amendment_inadmissible":
      return admissionDetail(event.type, payload);
    case "relation_created":
    case "relation_deleted":
      return relationDetail(payload);
    default:
      return null;
  }
}

function actorOf(event: EventDto): string | null {
  if (event.actorMember && event.actorName) {
    return `${event.actorMember.acronym} · ${event.actorName}`;
  }
  return event.actorMember?.acronym ?? event.actorName ?? null;
}

/**
 * «por …» of an event: the office it was done as (EventDto.actorOffice,
 * «por la Secretaría»), with the person and the cargo when the reader may
 * see them; otherwise whoever did it.
 */
function byOf(event: EventDto): string | null {
  const actor = actorOf(event);
  const office = event.actorOffice;
  if (office) {
    return actor
      ? t(`activity.byOfficeActor.${office}`, { actor })
      : t(`activity.byOffice.${office}`);
  }
  return actor ? t("amendment.history.by", { actor }) : null;
}

/**
 * The other amendments an event names, as ids: their codes in its text open
 * them, with a preview, where the page provides the links (AmendmentLinkedText).
 */
function mentionsOf(event: EventDto): string[] {
  const payload = event.payload ?? {};
  return [payload.sourceId, payload.transactionalId, payload.otherId]
    .map((value) => text(value))
    .filter((id): id is string => id !== null);
}

type HistoryItem = TimelineItem & { mentions: string[] };

const items = computed<HistoryItem[]>(() =>
  events.value.map((event) => {
    const key = closedByRejection(event)
      ? "amendment.history.closedByRejection"
      : closedBySources(event)
        ? "amendment.history.closedBySources"
        : restoredBySources(event)
          ? "amendment.history.restoredBySources"
          : `amendment.history.events.${event.type}`;
    const detail = detailOf(event);
    const by = byOf(event);
    // The server fills it only for the account acted as ("como tú") and
    // for Admins, who are never that account: they read whose it was.
    // (An account deleted since leaves no name: the Admin log still says it.)
    const impersonated = !event.impersonatedBy
      ? null
      : !isAdmin.value
        ? t("activity.impersonatedBy", { admin: event.impersonatedBy.name })
        : event.actorName
          ? t("activity.impersonatedByFor", {
              admin: event.impersonatedBy.name,
              actor: event.actorName,
            })
          : null;
    return {
      value: event.id,
      date: formatDateTime(event.createdAt, { locale: locale.value }),
      title: te(key) ? t(key) : t("amendment.history.events.other"),
      description: [detail, by, impersonated].filter(Boolean).join(" · "),
      icon: ICONS[event.type] ?? "i-lucide-circle-dot",
      mentions: mentionsOf(event),
    };
  }),
);
</script>

<template>
  <section class="flex flex-col gap-3" :aria-labelledby="titleId">
    <h3 :id="titleId" class="text-highlighted text-sm font-semibold">
      {{ t("amendment.history.title") }}
    </h3>

    <div
      v-if="loading && events.length === 0"
      class="flex flex-col gap-3"
      role="status"
    >
      <span class="sr-only">{{ t("common.loading") }}</span>
      <USkeleton
        v-for="i in 3"
        :key="i"
        aria-hidden="true"
        class="h-10 w-full"
      />
    </div>

    <UAlert
      v-else-if="failed"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      :title="t('amendment.history.error')"
      :actions="[
        {
          label: t('amendment.actions.retry'),
          color: 'neutral',
          variant: 'outline',
          onClick: load,
        },
      ]"
    />

    <p v-else-if="events.length === 0" class="text-muted text-sm">
      {{ t("amendment.history.empty") }}
    </p>

    <UTimeline
      v-else
      :items="items"
      :default-value="items.length - 1"
      size="xs"
      color="neutral"
      :ui="{ description: 'text-xs' }"
    >
      <template #description="{ item }">
        <AmendmentLinkedText
          v-if="labelOf && item.mentions.length > 0"
          :text="item.description ?? ''"
          :ids="item.mentions"
          :label-of="labelOf"
        />
        <template v-else>{{ item.description }}</template>
      </template>
    </UTimeline>
  </section>
</template>
