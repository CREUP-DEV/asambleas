<script setup lang="ts">
import type { AmendmentDto } from "~~/shared/types/api";
import type { Block } from "~~/shared/types/content";
import {
  revisionAnswerAsksFirst,
  revisionAnswerCompletes,
  revisionAnswerConfirm,
  revisionAnswerLabel,
  revisionConfirmingOpen,
  type RevisionAnswer,
  type RevisionAnswerText,
  type RevisionConfirming,
} from "./-revisionAnswer";
import { CONTENT_LANG } from "~/components/content/-contentLang";

/**
 * An inclusion proposed on a transactional and not resolved yet (user's
 * decision of 2026-11-19): the amendments it adds, the new text against the
 * original, and every party's answer. Its parties accept or reject it (the
 * Mesa records answers given in the room), the Secretaría validates a
 * member's once all accept, and whoever proposed it, the Mesa or the
 * Secretaría withdraw it. A rejection leaves the transactional as it was.
 *
 * The answer buttons follow AmendmentAcceptances (M-147/E-156): the
 * viewer's own party reads «Aceptar» (primary) and «Rechazar»; the Mesa
 * recording another party's answer reads «Registrar que CEUM la acepta».
 * What cannot be taken back asks first, in line, with the focus on its
 * button: a rejection, which closes the inclusion for every party, and the
 * acceptance that completes one the Mesa or the Secretaría proposed, which
 * applies it at once, the party's own («Aceptar y aplicar») as much as the
 * one the Mesa records (UXM-9). «Cancelar» gives the focus back to the
 * button that asked.
 */
const props = defineProps<{
  amendment: AmendmentDto;
  base: Block[];
  /** Base URL of the document's amendments: .../amendments. */
  amendmentsUrl: string;
  labelOf: (id: string) => string;
}>();

const emit = defineEmits<{ updated: [amendment: AmendmentDto] }>();

const { t } = useI18n();
const api = useApi();
const toast = useToast();
const { member } = useMe();

const revision = computed(() => props.amendment.openRevision ?? null);
const added = computed(() =>
  (revision.value?.addedSourceIds ?? []).map((id) => props.labelOf(id)),
);
const pending = computed(
  () =>
    revision.value?.acceptances.filter(
      (party) => party.decision === "pending",
    ) ?? [],
);
const moderate = computed(() => props.amendment.can.moderate);

/** Who may record each pending answer: the party itself, or the Mesa. */
function answerable(memberId: string): boolean {
  if (!revision.value?.can.answer) return false;
  return moderate.value || member.value?.id === memberId;
}

const busy = ref<string | null>(null);

function isOwn(memberId: string): boolean {
  return member.value?.id === memberId;
}

function text(entry: RevisionAnswerText): string {
  return entry.params ? t(entry.key, entry.params) : t(entry.key);
}

/** The answer asked about, whose and which. */
const asked = ref<RevisionConfirming | null>(null);
/**
 * The confirmation on screen: dropped as soon as its party answered
 * elsewhere or may no longer be answered (same revision id), so it never
 * keeps the other buttons disabled with nothing left to cancel.
 */
const confirming = computed(() =>
  revisionConfirmingOpen(
    asked.value,
    revision.value?.acceptances ?? [],
    answerable,
  ),
);
const confirmId = useId();
/** The answer buttons, by "member:answer", to give focus back on cancel. */
const answerButtons = new Map<string, HTMLElement>();
/** The confirming button (inside the list, so a function ref). */
let confirmButton: HTMLElement | null = null;

function elementOf(el: unknown): HTMLElement | null {
  return (el as { $el?: HTMLElement } | null)?.$el ?? null;
}

function rememberConfirmButton(el: unknown): void {
  confirmButton = elementOf(el);
}

function rememberAnswerButton(
  memberId: string,
  decision: RevisionAnswer,
  el: unknown,
): void {
  const key = `${memberId}:${decision}`;
  const node = elementOf(el);
  if (node) answerButtons.set(key, node);
  else answerButtons.delete(key);
}

// Another inclusion, or none, or the confirmation gone: forget it, so it
// never comes back.
watch(
  () => revision.value?.id ?? null,
  () => {
    asked.value = null;
  },
);
watch(confirming, (open) => {
  if (!open) asked.value = null;
});

function completes(memberId: string): boolean {
  return revision.value
    ? revisionAnswerCompletes(revision.value, memberId)
    : false;
}

async function choose(
  memberId: string,
  decision: RevisionAnswer,
): Promise<void> {
  if (!revisionAnswerAsksFirst(decision, completes(memberId))) {
    answer(memberId, decision);
    return;
  }
  asked.value = { memberId, decision };
  await nextTick();
  confirmButton?.focus();
}

/** Records the answer the confirmation asked about. */
function confirmAnswer(memberId: string): void {
  const open = confirming.value;
  if (open?.memberId === memberId) answer(memberId, open.decision);
}

async function cancelConfirm(): Promise<void> {
  const open = confirming.value;
  asked.value = null;
  await nextTick();
  if (open) {
    answerButtons.get(`${open.memberId}:${open.decision}`)?.focus();
  }
}

async function post(
  path: string,
  body: Record<string, unknown> | undefined,
  key: string,
  done: string,
): Promise<void> {
  if (!revision.value || busy.value) return;
  busy.value = key;
  try {
    const result = await api.send<AmendmentDto>(
      `${props.amendmentsUrl}/${encodeURIComponent(props.amendment.id)}/revisions/${encodeURIComponent(revision.value.id)}/${path}`,
      body ? { body } : {},
    );
    asked.value = null;
    emit("updated", result);
    toast.add({ title: done, color: "success", icon: "i-lucide-check" });
  } catch (error) {
    api.notifyError(error, "transactional.revision.failed");
  } finally {
    busy.value = null;
  }
}

function answer(memberId: string, decision: RevisionAnswer): void {
  void post(
    "acceptance",
    {
      decision,
      ...(isOwn(memberId) ? {} : { memberId }),
    },
    `${memberId}:${decision}`,
    decision === "accepted"
      ? t("transactional.revision.accepted")
      : t("transactional.revision.rejected"),
  );
}
</script>

<template>
  <section
    v-if="revision"
    class="border-warning/40 bg-warning/5 flex flex-col gap-3 rounded-md border p-3 sm:p-4"
    :aria-label="t('transactional.revision.title')"
  >
    <div class="flex items-start gap-2">
      <UIcon
        name="i-lucide-git-pull-request-arrow"
        class="text-warning mt-0.5 size-4 shrink-0"
        aria-hidden="true"
      />
      <div class="min-w-0 space-y-1">
        <h3 class="text-highlighted text-sm font-semibold">
          {{ t("transactional.revision.title") }}
        </h3>
        <p class="text-default text-sm">
          {{
            t("transactional.revision.adds", {
              list: added.join(", ") || t("transactional.revision.addsNone"),
            })
          }}
        </p>
        <p class="text-muted text-sm">
          {{
            revision.status === "pending_validation"
              ? t("transactional.revision.awaitsValidation")
              : t("transactional.revision.awaitsParties", {
                  members: pending
                    .map((party) => party.member.acronym)
                    .join(", "),
                })
          }}
        </p>
      </div>
    </div>

    <div class="border-default bg-default rounded-md border p-3">
      <p class="text-muted mb-2 text-xs">
        {{ t("transactional.revision.newText") }}
      </p>
      <ContentAmendmentDiff
        :id="`${amendment.id}-revision`"
        :base="base"
        :ops="revision.ops"
        :context="1"
      />
    </div>
    <p
      v-if="
        revision.justification &&
        revision.justification !== amendment.justification
      "
      class="content-font text-default text-sm whitespace-pre-line"
      :lang="CONTENT_LANG"
    >
      {{ revision.justification }}
    </p>

    <ul class="flex flex-col gap-1.5">
      <li
        v-for="party in revision.acceptances"
        :key="party.member.id"
        class="flex flex-col gap-2 text-sm"
      >
        <div class="flex flex-wrap items-center gap-2">
          <CommonMemberBadge :member="party.member" />
          <span class="text-muted">
            {{ t(`transactional.revision.decision.${party.decision}`) }}
          </span>
        </div>
        <template
          v-if="party.decision === 'pending' && answerable(party.member.id)"
        >
          <!-- What cannot be taken back: confirm first. -->
          <div
            v-if="confirming?.memberId === party.member.id"
            class="flex flex-col gap-2"
            role="group"
            :aria-labelledby="confirmId"
          >
            <p :id="confirmId" class="text-default">
              {{
                text(
                  revisionAnswerConfirm(
                    isOwn(party.member.id),
                    confirming.decision,
                    party.member.acronym,
                  ).text,
                )
              }}
            </p>
            <div class="flex flex-wrap gap-2">
              <UButton
                :ref="rememberConfirmButton"
                size="sm"
                :color="
                  confirming.decision === 'rejected' ? 'error' : 'primary'
                "
                :icon="
                  confirming.decision === 'rejected'
                    ? 'i-lucide-x'
                    : 'i-lucide-check'
                "
                :label="
                  text(
                    revisionAnswerConfirm(
                      isOwn(party.member.id),
                      confirming.decision,
                      party.member.acronym,
                    ).confirm,
                  )
                "
                :loading="busy === `${party.member.id}:${confirming.decision}`"
                :disabled="busy !== null"
                @click="confirmAnswer(party.member.id)"
              />
              <UButton
                size="sm"
                color="neutral"
                variant="ghost"
                :label="t('amendment.actions.cancel')"
                :disabled="busy !== null"
                @click="cancelConfirm"
              />
            </div>
          </div>
          <div v-else class="flex flex-wrap gap-2">
            <!-- The viewer's own answer is the primary action. -->
            <UButton
              :ref="
                (el) => rememberAnswerButton(party.member.id, 'accepted', el)
              "
              size="sm"
              icon="i-lucide-check"
              :color="isOwn(party.member.id) ? 'primary' : 'neutral'"
              :variant="isOwn(party.member.id) ? 'solid' : 'outline'"
              :label="
                text(
                  revisionAnswerLabel(
                    isOwn(party.member.id),
                    'accepted',
                    party.member.acronym,
                  ),
                )
              "
              :loading="busy === `${party.member.id}:accepted`"
              :disabled="busy !== null || confirming !== null"
              @click="choose(party.member.id, 'accepted')"
            />
            <UButton
              :ref="
                (el) => rememberAnswerButton(party.member.id, 'rejected', el)
              "
              size="sm"
              icon="i-lucide-x"
              color="neutral"
              variant="outline"
              :label="
                text(
                  revisionAnswerLabel(
                    isOwn(party.member.id),
                    'rejected',
                    party.member.acronym,
                  ),
                )
              "
              :disabled="busy !== null || confirming !== null"
              @click="choose(party.member.id, 'rejected')"
            />
          </div>
        </template>
      </li>
    </ul>

    <div
      v-if="revision.can.validate || revision.can.cancel"
      class="flex flex-wrap gap-2"
    >
      <UButton
        v-if="revision.can.validate"
        size="sm"
        icon="i-lucide-badge-check"
        :label="t('transactional.revision.validate')"
        :loading="busy === 'validate'"
        :disabled="busy !== null"
        @click="
          post(
            'validate',
            undefined,
            'validate',
            t('transactional.revision.validated'),
          )
        "
      />
      <UButton
        v-if="revision.can.cancel"
        size="sm"
        color="neutral"
        variant="outline"
        icon="i-lucide-undo-2"
        :label="t('transactional.revision.cancel')"
        :loading="busy === 'cancel'"
        :disabled="busy !== null"
        @click="
          post(
            'cancel',
            undefined,
            'cancel',
            t('transactional.revision.cancelled'),
          )
        "
      />
    </div>
  </section>
</template>
