<script setup lang="ts">
import type {
  AcceptanceBody,
  AcceptanceDto,
  AmendmentDto,
  MemberRef,
} from "~~/shared/types/api";
import {
  proposerAcceptanceShown,
  transactionalPartySources,
} from "~/composables/amendment/transactional";
import {
  transactionalAcceptConfirm,
  transactionalAcceptanceCompletes,
  transactionalAnswerAsksFirst,
  transactionalSourceCodes,
} from "~/components/transactional/-acceptance";

/**
 * Who has to accept a transactional: the main author of each amendment it
 * would replace (design.md, "Transactionals"), with what each answered and
 * when, so co-authors always see what their main author decided. A pending
 * main author answers for itself here ("Aceptar" / "Rechazar",
 * `can.accept`); the Mesa records the answer one gives in the room. Rows
 * kept from before main authors existed (the document's presenter, role
 * "proponent") read as such. An answer the Mesa recorded says so ("La Mesa,
 * en nombre de CEUM, la ha aceptado"). Where the transactional stands as a
 * whole is said once, by the review panel above, so this list does not
 * repeat it.
 *
 * The Mesa's buttons say what they do ("Registrar que CEUM la acepta").
 * Two answers cannot be taken back, so they ask first
 * (transactional/-acceptance.ts, UXM-9): a rejection closes it for everyone
 * ("Rechazar", "Registrar que CEUM la rechaza"), and an acceptance that
 * completes a validated one, the party's own («Aceptar y sustituir») as
 * much as the one the Mesa records, replaces the amendments it groups (as
 * in the session console). Any other own «Aceptar» acts at once: the
 * transactional's text is right above. Only the viewer's own answer is a
 * primary button; recording someone else's answer is secondary.
 */
const props = withDefaults(
  defineProps<{
    amendment: AmendmentDto;
    /** URL of the amendment: .../amendments/{id}. */
    url: string;
    actorMemberId: string | null;
    /** The amendments it combines that the viewer sees. */
    sources?: AmendmentDto[];
    labelOf?: (id: string) => string;
    /**
     * The document's presenters, main one first: the line that says how
     * the presenter answers it (user's decision of 2026-11-21).
     */
    presenters?: MemberRef[];
  }>(),
  { sources: () => [], labelOf: undefined, presenters: () => [] },
);

const emit = defineEmits<{
  updated: [amendment: AmendmentDto];
  conflict: [];
}>();

const { t, locale } = useI18n();
const api = useApi();
const toast = useToast();
const titleId = useId();

type Answer = AcceptanceBody["decision"];

const busy = ref<string | null>(null);
/** The answer being confirmed: whose (member id) and which. */
const confirming = ref<{ memberId: string; decision: Answer } | null>(null);
const confirmId = useId();
/**
 * Each party's answer buttons, by "member:answer", to give focus back to
 * the one that asked on cancel (not reactive).
 */
const answerButtons = new Map<string, HTMLElement>();
/** The confirming button (inside the list, so a function ref). */
let confirmButton: HTMLElement | null = null;

watch(
  () => props.amendment.id,
  () => {
    confirming.value = null;
  },
);

function elementOf(el: unknown): HTMLElement | null {
  return (el as { $el?: HTMLElement } | null)?.$el ?? null;
}

function rememberConfirmButton(el: unknown): void {
  confirmButton = elementOf(el);
}

function rememberAnswerButton(id: string, decision: Answer, el: unknown): void {
  const key = `${id}:${decision}`;
  const node = elementOf(el);
  if (node) answerButtons.set(key, node);
  else answerButtons.delete(key);
}

async function cancelConfirm(): Promise<void> {
  const asked = confirming.value;
  confirming.value = null;
  await nextTick();
  if (asked) answerButtons.get(`${asked.memberId}:${asked.decision}`)?.focus();
}

const open = computed(() => props.amendment.status === "submitted");

/**
 * Who presented it and when (AmendmentDto.proposer; none for the Mesa's in
 * session), and, while it is open, how the document's presenter answers
 * it: a presenter that presented it accepts it by doing so; otherwise the
 * main presenter answers once the Secretaría validates it, as with any
 * amendment (not a party: user's decision of 2026-11-21).
 */
const proposerLine = computed(() => {
  const proposer = props.amendment.proposer;
  if (!proposer) return null;
  return {
    text: t("amendment.acceptances.presentedBy", {
      member: proposer.member.acronym,
    }),
    at: proposer.at
      ? formatDateTime(proposer.at, { locale: locale.value })
      : null,
  };
});
const presenterLine = computed<{ text: string; accepted: boolean } | null>(
  () => {
    if (!open.value) return null;
    const main = props.presenters[0];
    const proposer = props.amendment.proposer?.member;
    // What will happen, or the acceptance it gave; never against the
    // answer on record (proposerAcceptanceShown).
    if (proposer && proposerAcceptanceShown(props.amendment)) {
      return {
        text: t("amendment.acceptances.presenterAccepts", {
          member: proposer.acronym,
        }),
        accepted: true,
      };
    }
    if (!main || props.amendment.validatedAt !== null) return null;
    return {
      text: t("amendment.acceptances.presenterLater", {
        member: main.acronym,
      }),
      accepted: false,
    };
  },
);
const acceptedCount = computed(
  () =>
    props.amendment.acceptances.filter(
      (acceptance) => acceptance.decision === "accepted",
    ).length,
);
/** Nobody said no yet: a rejection would still close it. */
const showRule = computed(
  () =>
    open.value &&
    props.amendment.acceptances.some((party) => party.decision === "pending") &&
    !props.amendment.acceptances.some((party) => party.decision === "rejected"),
);

function isOwn(party: AcceptanceDto): boolean {
  return party.member.id === props.actorMemberId;
}

/**
 * Whether this acceptance is the last one a validated transactional waits
 * for: recording it replaces the amendments it groups.
 */
function completes(party: AcceptanceDto): boolean {
  return transactionalAcceptanceCompletes(props.amendment, party.member.id);
}

/**
 * Asks first for an answer that cannot be taken back: any rejection, and
 * the acceptance that completes it, own or the Mesa's (UXM-9). Any other
 * "Aceptar" acts at once.
 */
function asksFirst(party: AcceptanceDto, decision: Answer): boolean {
  return transactionalAnswerAsksFirst(decision, completes(party));
}

/**
 * The confirmation stays only while its party may still be answered here
 * and the answer still asks first: if the Secretaría takes the validation
 * back or a refetch changes who is missing, an open «Registrar la
 * aceptación» would otherwise turn into the party's own «Aceptar» wording
 * while keeping the other buttons disabled.
 */
watch(
  () => {
    const asked = confirming.value;
    if (!asked) return true;
    const party = props.amendment.acceptances.find(
      (entry) => entry.member.id === asked.memberId,
    );
    return (
      party !== undefined &&
      canAnswer(party) &&
      asksFirst(party, asked.decision)
    );
  },
  (holds) => {
    if (!holds) confirming.value = null;
  },
);

async function choose(party: AcceptanceDto, decision: Answer): Promise<void> {
  if (!asksFirst(party, decision)) {
    await answer(party, decision);
    return;
  }
  confirming.value = { memberId: party.member.id, decision };
  await nextTick();
  confirmButton?.focus();
}

/** Records the answer the confirmation asked about. */
async function confirmAnswer(party: AcceptanceDto): Promise<void> {
  const asked = confirming.value;
  if (asked?.memberId === party.member.id) await answer(party, asked.decision);
}

/** The transactional's own label and those of what it groups, as shown. */
const ownCode = computed(
  () => props.amendment.code ?? props.labelOf?.(props.amendment.id) ?? "",
);
const sourceCodes = computed(() =>
  transactionalSourceCodes(
    props.amendment.sourceIds,
    props.labelOf,
    props.sources,
  ),
);

/** The confirmation of an acceptance (only one that completes it asks). */
function acceptConfirm(party: AcceptanceDto) {
  return transactionalAcceptConfirm(
    isOwn(party),
    completes(party),
    ownCode.value,
    sourceCodes.value,
  );
}

/** What the confirmation says before the answer is recorded. */
function confirmText(party: AcceptanceDto, decision: Answer): string {
  if (decision === "accepted") {
    const { text } = acceptConfirm(party);
    return t(text.key, text.params ?? {});
  }
  return isOwn(party)
    ? t("amendment.acceptances.rejectConfirm")
    : t("amendment.acceptances.recordRejectConfirm", {
        member: party.member.acronym,
      });
}

function confirmLabel(party: AcceptanceDto, decision: Answer): string {
  if (decision === "accepted") {
    const { confirm } = acceptConfirm(party);
    return t(confirm.key, confirm.params ?? {});
  }
  return isOwn(party)
    ? t("amendment.acceptances.reject")
    : t("session.acceptance.confirmReject.confirm");
}

/** "autor principal de 12 · CEUM 4", or the role of an older row. */
function roleLabel(party: AcceptanceDto): string {
  if (party.role === "proponent") {
    return t("amendment.acceptances.roles.proponent");
  }
  const answersFor = transactionalPartySources(props.sources, party.member.id);
  if (answersFor.length === 0 || !props.labelOf) {
    return t("amendment.acceptances.roles.mainAuthor");
  }
  return t("amendment.acceptances.roles.mainAuthorOf", {
    list: answersFor.map((source) => props.labelOf!(source.id)).join(", "),
  });
}

const ANSWER_LOOK: Record<
  AcceptanceDto["decision"],
  { icon: string; class: string }
> = {
  pending: { icon: "i-lucide-hourglass", class: "text-muted" },
  accepted: { icon: "i-lucide-circle-check", class: "text-success" },
  rejected: { icon: "i-lucide-circle-x", class: "text-error" },
};

/**
 * What the party answered, as a sentence: "CEUM la ha aceptado", or "La
 * Mesa, en nombre de CEUM, la ha aceptado" when the Mesa recorded it. Once
 * it is closed, nobody waits for a missing answer any more: "CEUM no llegó
 * a responder".
 */
function answerLabel(party: AcceptanceDto): string {
  const params = { member: party.member.acronym };
  if (party.decision === "pending") {
    return t(
      `amendment.acceptances.answers.${open.value ? "pending" : "notAnswered"}`,
      params,
    );
  }
  return party.recordedBy === "mesa"
    ? t(`amendment.acceptances.answersByMesa.${party.decision}`, params)
    : t(`amendment.acceptances.answers.${party.decision}`, params);
}

function canAnswer(party: AcceptanceDto): boolean {
  if (!open.value || party.decision !== "pending") return false;
  if (isOwn(party)) return props.amendment.can.accept;
  return props.amendment.can.moderate;
}

async function answer(party: AcceptanceDto, decision: Answer): Promise<void> {
  busy.value = `${party.member.id}:${decision}`;
  try {
    const body: AcceptanceBody = {
      decision,
      ...(isOwn(party) ? {} : { memberId: party.member.id }),
    };
    const updated = await api.send<AmendmentDto>(`${props.url}/acceptance`, {
      body,
    });
    confirming.value = null;
    toast.add({
      title: t("amendment.acceptances.recorded"),
      description:
        decision === "rejected"
          ? t("amendment.acceptances.rejectedDescription")
          : undefined,
      color: "success",
      icon: "i-lucide-check",
    });
    emit("updated", updated);
  } catch (error) {
    api.notifyError(error, "amendment.acceptances.failed");
    if (api.isConflict(error)) {
      confirming.value = null;
      emit("conflict");
    }
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <section class="flex flex-col gap-3" :aria-labelledby="titleId">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 :id="titleId" class="text-highlighted text-sm font-semibold">
        {{ t("amendment.acceptances.title") }}
      </h3>
      <span
        v-if="amendment.acceptances.length > 0"
        class="text-muted text-xs tabular-nums"
      >
        {{
          t("amendment.acceptances.summary", {
            accepted: acceptedCount,
            total: amendment.acceptances.length,
          })
        }}
      </span>
    </div>

    <p v-if="showRule" class="text-muted text-sm">
      {{ t("amendment.acceptances.rule") }}
    </p>

    <!-- Who presented it, and how the document's presenter answers it. -->
    <ul
      v-if="proposerLine || presenterLine"
      class="flex flex-col gap-1 text-sm"
    >
      <li v-if="proposerLine" class="flex items-start gap-2">
        <UIcon
          name="i-lucide-send"
          class="text-muted mt-0.5 size-4 shrink-0"
          aria-hidden="true"
        />
        <span>
          <span class="text-default">{{ proposerLine.text }}</span>
          <span v-if="proposerLine.at" class="text-dimmed text-xs tabular-nums">
            · {{ proposerLine.at }}
          </span>
        </span>
      </li>
      <li v-if="presenterLine" class="flex items-start gap-2">
        <UIcon
          :name="
            presenterLine.accepted
              ? 'i-lucide-circle-check'
              : 'i-lucide-hourglass'
          "
          class="mt-0.5 size-4 shrink-0"
          :class="presenterLine.accepted ? 'text-success' : 'text-muted'"
          aria-hidden="true"
        />
        <span class="text-default">{{ presenterLine.text }}</span>
      </li>
    </ul>

    <p v-if="amendment.acceptances.length === 0" class="text-muted text-sm">
      {{ t("amendment.acceptances.none") }}
    </p>

    <ul v-else class="divide-default flex flex-col divide-y">
      <li
        v-for="party in amendment.acceptances"
        :key="party.member.id"
        class="flex flex-col gap-2 py-2"
      >
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <CommonMemberBadge :member="party.member" show-name wrap />
          <span class="text-dimmed text-xs">{{ roleLabel(party) }}</span>
        </div>
        <p class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <UIcon
            :name="ANSWER_LOOK[party.decision].icon"
            class="size-4 shrink-0"
            :class="ANSWER_LOOK[party.decision].class"
            aria-hidden="true"
          />
          <span class="text-default">{{ answerLabel(party) }}</span>
          <span v-if="party.decidedAt" class="text-dimmed text-xs">
            {{ formatDateTime(party.decidedAt, { locale }) }}
          </span>
        </p>
        <!-- An answer that cannot be taken back: confirm first. -->
        <div
          v-if="canAnswer(party) && confirming?.memberId === party.member.id"
          class="flex flex-col gap-2"
          role="group"
          :aria-labelledby="confirmId"
        >
          <p :id="confirmId" class="text-default text-sm">
            {{ confirmText(party, confirming.decision) }}
          </p>
          <div class="flex flex-wrap gap-2">
            <UButton
              :ref="rememberConfirmButton"
              :icon="
                confirming.decision === 'accepted'
                  ? 'i-lucide-check'
                  : 'i-lucide-x'
              "
              :color="confirming.decision === 'accepted' ? 'primary' : 'error'"
              size="sm"
              :loading="busy === `${party.member.id}:${confirming.decision}`"
              :disabled="busy !== null"
              :label="confirmLabel(party, confirming.decision)"
              @click="confirmAnswer(party)"
            />
            <UButton
              color="neutral"
              variant="ghost"
              size="sm"
              :disabled="busy !== null"
              :label="t('amendment.actions.cancel')"
              @click="cancelConfirm"
            />
          </div>
        </div>
        <div v-else-if="canAnswer(party)" class="flex flex-wrap gap-2">
          <!-- The viewer's own answer is the primary action. -->
          <UButton
            :ref="(el) => rememberAnswerButton(party.member.id, 'accepted', el)"
            icon="i-lucide-check"
            size="sm"
            :color="isOwn(party) ? 'primary' : 'neutral'"
            :variant="isOwn(party) ? 'solid' : 'outline'"
            :loading="busy === `${party.member.id}:accepted`"
            :disabled="busy !== null || confirming !== null"
            :label="
              isOwn(party)
                ? t('amendment.acceptances.accept')
                : t('amendment.acceptances.recordAcceptFor', {
                    member: party.member.acronym,
                  })
            "
            @click="choose(party, 'accepted')"
          />
          <UButton
            :ref="(el) => rememberAnswerButton(party.member.id, 'rejected', el)"
            icon="i-lucide-x"
            color="neutral"
            variant="outline"
            size="sm"
            :disabled="busy !== null || confirming !== null"
            :label="
              isOwn(party)
                ? t('amendment.acceptances.reject')
                : t('amendment.acceptances.recordRejectFor', {
                    member: party.member.acronym,
                  })
            "
            @click="choose(party, 'rejected')"
          />
        </div>
      </li>
    </ul>
  </section>
</template>
