<script setup lang="ts">
import { amendmentsApi } from "~/composables/document/-apiPaths";
import {
  PROPONENT_POSITIONS,
  type ProponentPosition,
} from "~~/shared/constants/domain";
import type {
  AmendmentDto,
  DocumentSummaryDto,
  PositionBody,
} from "~~/shared/types/api";
import {
  amendmentPositionBlocker,
  presenterSeesValidated,
} from "~/composables/amendment/workspace";
import {
  amendmentRule,
  answerableAfterDecision,
} from "~~/shared/utils/positions";
import { sessionPositionMenu } from "~/composables/session/sessionModel";
import {
  composerTakes,
  pendingTransactionalsOver,
  transactAnswerLeads,
  transactComposerLocation,
  workspaceAmendmentLocation,
} from "~/composables/amendment/transactAnswer";
import { useTransactAnswer } from "~/composables/amendment/useTransactAnswer";
import { incorporatedClashIds } from "~/components/proponent-review/-review";
import type { AmendmentSheetRow } from "~/composables/control-sheet/-model";
import { answerDraftAfter } from "./-drafts";
import { documentPagePath } from "~/composables/document/documentLinks";

/**
 * «Respuesta del proponente» in a row's side panel: who answered and what,
 * and, for whoever may answer it (`can.position`: a presenter of the
 * document, main or co-presenter, or the Mesa, the Secretaría and the
 * Presidencia for them), the answers to choose from. The choice is a
 * draft, saved with the rest of the panel by its one «Guardar» (RowPanel
 * calls `save`, and reads `editable`, `dirty` and `saving`). The same answer as the document's and the console's, through the same
 * endpoint and lock (`positionUpdatedAt`), so it is recorded like any other
 * (position_changed, with who gave it). «Propone una transaccional» is
 * offered only where it leads to writing one (transactAnswerLeads: an
 * amendment a transactional can combine, for a viewer who may write it;
 * user's decision of 2026-11-21), and choosing it asks first
 * (useTransactAnswer): «Redactar la transaccional» saves the answer and
 * opens the document's composer with the amendment chosen (or the one
 * already on its way), «Solo guardar la respuesta» saves it alone, and
 * cancelling leaves the answer as it was. An answer already given so
 * still shows, with a discreet way to the composer.
 * Nothing is offered once the document is voted; while the amendment
 * cannot be answered yet the panel says what it waits for (validation,
 * the main authors of a transactional, the assembly's admission,
 * publication). Accepting
 * where accepted amendments are incorporated says so under the option,
 * with the amendments already in the text it clashes with («Choca con 12 ·
 * UGR1, ya incorporada», incorporatedClashIds, as the workspace's answer
 * and the presenter's review say it: MOT-3), and saving is the
 * confirmation. One the assembly already approved (by a vote,
 * by assent or as a formal one: answerableAfterDecision) can still be
 * answered until the final vote, but changing its answer changes nothing
 * else: its options say nothing about what they do and one line says the
 * approval stays.
 */
const props = defineProps<{
  row: AmendmentSheetRow;
  document: DocumentSummaryDto | null;
  /**
   * The document's amendments as loaded: the transactionals already on
   * their way over this one, and what the composer would take.
   */
  amendments?: readonly AmendmentDto[];
  /** The document has its final vote: nothing leads to a transactional. */
  finalVoted?: boolean;
}>();
const emit = defineEmits<{ saved: [amendment: AmendmentDto] }>();

const { t } = useI18n();
const api = useApi();
const toast = useToast();
const { member } = useMe();
const { assembly, apiBase, sectionPath } = useCurrentAssembly();
const transactQuestion = useTransactAnswer();

const amendment = computed(() => props.row.amendment);
const position = computed(() => props.row.position);
const current = computed<ProponentPosition>(
  () => position.value?.position ?? "pending",
);

/** The main presenter, by its name: whom the Mesa answers for. */
const presenter = computed(() =>
  props.document?.proponent
    ? memberSpokenName(props.document.proponent)
    : t("amendment.position.thePresenter"),
);
/** The presenter who gave a presenter's answer, as the document names it. */
const answerer = computed(() => {
  const id = position.value?.answeredBy;
  const document = props.document;
  const found =
    id && document
      ? [document.proponent, ...document.coProponents].find(
          (entry) => entry?.id === id,
        )
      : null;
  return found ? memberSpokenName(found) : presenter.value;
});
/** Who said it: a presenter, the Mesa for it, or nobody (formal, by itself). */
const answerText = computed(() => {
  const value = current.value;
  const answer = position.value;
  if (value === "pending" || !answer) return null;
  if (answer.recordedBy === "auto" && value === "accept") {
    return t("amendment.position.answerAuto");
  }
  return answer.recordedBy === "mesa"
    ? t(`${positionRecorderKey(answer, ANSWERS_BY_RECORDER_KEYS)}.${value}`, {
        member: presenter.value,
      })
    : t(`amendment.position.answers.${value}`, { member: answerer.value });
});

const menu = computed(() =>
  props.document
    ? sessionPositionMenu(
        amendment.value,
        props.document.acceptedAmendments,
        false,
      )
    : null,
);
const editable = computed(
  () => Boolean(menu.value) && !menu.value?.waitsPublication,
);
/** What an undecided amendment waits for before anyone can answer it. */
const blocker = computed(() =>
  props.document && !editable.value && !menu.value?.waitsPublication
    ? amendmentPositionBlocker(
        amendment.value,
        props.document.acceptedAmendments,
        { presenterSeesValidated: presenterSeesValidated(props.document) },
      )
    : null,
);
/** The viewer presents the document itself, or answers for its presenters. */
const forPresenters = computed(() => {
  const id = member.value?.id;
  const document = props.document;
  if (!id || !document) return true;
  return !(
    document.proponent?.id === id ||
    document.coProponents.some((entry) => entry.id === id)
  );
});

const busy = ref(false);
const choice = ref<ProponentPosition>(current.value);
/** A choice not saved yet, while the amendment can be answered. */
const dirty = computed(() => editable.value && choice.value !== current.value);
// Another amendment starts over; a new answer from elsewhere is taken
// unless the reader has chosen another one meanwhile.
watch(
  () => amendment.value.id,
  () => {
    choice.value = current.value;
  },
);
watch(current, (value, previous) => {
  if (!busy.value)
    choice.value = answerDraftAfter(choice.value, previous, value);
});

/** Its acceptance incorporates it (always a formal one, amendmentRule). */
const incorporates = computed(
  () =>
    amendmentRule(
      amendment.value.kind,
      props.document?.acceptedAmendments ?? "vote",
    ) === "incorporate",
);
/**
 * Approved by the assembly: the answer is recorded and the approval and
 * the text stay (not one the acceptance incorporated, which follows it).
 */
const afterDecision = computed(() => answerableAfterDecision(amendment.value));

/** The document's amendments by id, for the transactionals over this one. */
const byId = computed(
  () =>
    new Map(
      (props.amendments ?? []).map((entry) => [entry.id, entry] as const),
    ),
);
/** The document in the workspace, where the composer is. */
const documentPath = computed(() =>
  props.document ? documentPagePath(sectionPath(), props.document.slug) : null,
);
/**
 * «Propone una transaccional» leads to writing it for this viewer: the
 * Mesa, or a presenter of the document (whom the workspace lets combine
 * any amendment of it), over an amendment a transactional can combine.
 */
const transactLeads = computed(() => {
  const document = props.document;
  if (!document || !documentPath.value) return false;
  return transactAnswerLeads(amendment.value, {
    document: {
      format: document.format,
      status: document.status,
      finalVoted: Boolean(props.finalVoted) || document.consolidated,
    },
    assemblyClosed: assembly.value?.status === "closed",
    canDraft: amendment.value.can.moderate || !forPresenters.value,
  });
});
/** The transactionals over it still on their way, as the viewer sees them. */
const pendingTransactionals = computed(() =>
  pendingTransactionalsOver(amendment.value, byId.value).map((entry) => ({
    id: entry.id,
    label: entry.code ?? t("amendment.unnumberedLabel"),
  })),
);
const code = computed(
  () => amendment.value.code ?? t("amendment.unnumberedLabel"),
);

/**
 * Under «Aceptar» while accepting would incorporate it: the amendments
 * already in the text it clashes with, as the workspace and the presenter's
 * review warn (MOT-3). Only the amendments of its own document count.
 */
const clashText = computed(() => {
  const document = props.document;
  if (!document || afterDecision.value) return null;
  const ids = incorporatedClashIds(
    amendment.value,
    document.acceptedAmendments,
    (props.amendments ?? []).filter(
      (entry) => entry.documentId === amendment.value.documentId,
    ),
  );
  if (ids.length === 0) return null;
  return t(
    "amendment.position.clashIncorporated",
    {
      list: ids
        .map((id) => byId.value.get(id)?.code ?? t("amendment.unnumberedLabel"))
        .join(", "),
    },
    ids.length,
  );
});

const items = computed(() =>
  PROPONENT_POSITIONS.filter(
    (value) =>
      value !== "transact" ||
      current.value === "transact" ||
      transactLeads.value,
  ).map((value) => ({
    value,
    label: t(`amendment.position.options.${value}`),
    description: afterDecision.value
      ? undefined
      : value === "accept" && incorporates.value
        ? [
            t("amendment.position.descriptions.acceptIncorporate"),
            clashText.value,
          ]
            .filter(Boolean)
            .join(" ")
        : t(`amendment.position.descriptions.${value}`),
  })),
);

/** The amendment as the last save answered it. */
let lastSaved: AmendmentDto | null = null;

/** Saves the chosen answer; true when there was nothing to save or it saved. */
async function save(): Promise<boolean> {
  const document = props.document;
  if (!document || busy.value || !dirty.value) return true;
  busy.value = true;
  const body: PositionBody = {
    position: choice.value,
    comment: amendment.value.position?.comment ?? null,
    positionUpdatedAt:
      amendment.value.position?.updatedAt ?? position.value?.updatedAt ?? null,
  };
  try {
    const updated = await api.send<AmendmentDto>(
      `${amendmentsApi(apiBase.value, document.id, amendment.value.id)}/position`,
      { method: "PUT", body },
    );
    toast.add({
      title: t("amendment.position.saved"),
      description: afterDecision.value
        ? t("amendment.position.savedDecided")
        : undefined,
      icon: "i-lucide-check",
    });
    lastSaved = updated;
    emit("saved", updated);
    return true;
  } catch (error) {
    choice.value = current.value;
    api.notifyError(error, "amendment.position.saveFailed");
    return false;
  } finally {
    busy.value = false;
  }
}

/**
 * A choice from the options. «Propone una transaccional», where it leads to
 * writing one and is not the answer already, asks first: cancelling puts
 * the option back as it was, «Solo guardar la respuesta» saves it, and
 * «Redactar la transaccional» (or opening the one on its way) saves it and
 * goes to the document's workspace in this tab (Back finds the sheet as it
 * was left). Every other choice is a draft for «Guardar».
 */
async function choose(value: ProponentPosition): Promise<void> {
  const previous = choice.value;
  const before = current.value;
  choice.value = value;
  if (
    value !== "transact" ||
    current.value === "transact" ||
    !transactLeads.value
  ) {
    return;
  }
  const result = await transactQuestion.ask({
    code: code.value,
    mesaFor: forPresenters.value ? presenter.value : null,
    pending: pendingTransactionals.value,
  });
  if (result.action === "cancel") {
    // Set after the radio took the click, so it shows the old one again;
    // an answer given elsewhere while the question was open (which the
    // watch on `current` left alone, the choice being «transacciona») is
    // taken unless the reader had a draft of their own.
    await nextTick();
    choice.value = answerDraftAfter(previous, before, current.value);
    return;
  }
  lastSaved = null;
  if (!(await save())) return;
  if (result.action === "save") return;
  await goToTransactional(result.action === "open" ? result.id : null);
}

/**
 * The composer on this amendment (null), or the transactional `openId` on
 * its way, in the document's workspace. The composer only when the
 * amendment as saved can still be combined: otherwise it would open empty,
 * so it says so and stays.
 */
async function goToTransactional(openId: string | null): Promise<void> {
  const path = documentPath.value;
  if (!path) return;
  if (openId) {
    await navigateTo(workspaceAmendmentLocation(path, openId));
    return;
  }
  const saved =
    lastSaved?.id === amendment.value.id ? lastSaved : amendment.value;
  if (!composerTakes(saved, byId.value)) {
    toast.add({
      title: t("amendment.transactAnswer.notCombinable", { code: code.value }),
      color: "warning",
      icon: "i-lucide-triangle-alert",
    });
    return;
  }
  await navigateTo(transactComposerLocation(path, [saved.id]));
}

defineExpose({ editable, dirty, saving: busy, save });
</script>

<template>
  <section
    class="space-y-2"
    aria-labelledby="control-sheet-position-title"
    :aria-busy="busy || undefined"
  >
    <h3
      id="control-sheet-position-title"
      class="text-highlighted text-sm font-medium"
    >
      {{ t("controlSheet.columns.position") }}
    </h3>
    <p class="text-default text-sm">
      {{ answerText ?? t("controlSheet.positionNone") }}
    </p>

    <p v-if="menu?.waitsPublication" class="text-muted text-xs">
      {{ t("session.position.waitsPublicationFor", { member: presenter }) }}
    </p>
    <p v-else-if="blocker" class="text-muted text-xs">
      {{ t(`amendment.position.blocked.${blocker}`) }}
    </p>

    <template v-else-if="editable">
      <p class="text-muted text-xs">
        {{
          forPresenters
            ? t("controlSheet.panel.positionFor", { member: presenter })
            : t("controlSheet.panel.positionHint")
        }}
      </p>
      <p v-if="afterDecision" class="text-muted text-xs">
        {{ t("amendment.position.next.decided") }}
      </p>
      <URadioGroup
        :model-value="choice"
        :items="items"
        :legend="t('amendment.position.label')"
        :disabled="busy || transactQuestion.asking.value"
        :ui="{ legend: 'sr-only' }"
        @update:model-value="(value) => choose(value as ProponentPosition)"
      />
      <!-- Answered «transacciona» already: the way to the composer. -->
      <UButton
        v-if="current === 'transact' && choice === 'transact' && transactLeads"
        color="neutral"
        variant="link"
        size="xs"
        icon="i-lucide-git-merge"
        class="px-0"
        :label="
          pendingTransactionals[0]
            ? t('amendment.transactAnswer.openPending', {
                code: pendingTransactionals[0].label,
              })
            : t('amendment.transactAnswer.draftButton')
        "
        @click="goToTransactional(pendingTransactionals[0]?.id ?? null)"
      />
    </template>
  </section>
</template>
