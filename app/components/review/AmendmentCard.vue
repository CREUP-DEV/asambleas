<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import type { AmendmentDto } from "~~/shared/types/api";
import { alwaysPublishedOnValidation } from "~~/shared/utils/positions";
import type { Block } from "~~/shared/types/content";
import {
  canReclassifyAmendment,
  reclassifyTarget,
} from "~~/shared/utils/amendmentReclassify";
import {
  canRecordAdmission,
  isAwaitingAssembly,
  isAwaitingAuthors,
  isAwaitingPublication,
  isAwaitingValidation,
  missingAuthors,
  SELECT_TOUCH_UI,
  type ReviewAmendmentAction,
} from "~/composables/review/-queue";
import { CONTENT_LANG } from "~/components/content/-contentLang";
import { amendmentDisplayLabel } from "~/composables/amendment/workspace";

/**
 * One amendment in the validation inbox: who presents it, a sentence saying
 * where it stands, its changes over the published text and its
 * justification. The actions depend on where it stands:
 * - waiting for validation: "Validar y publicar" (main) and "Devolver" (to
 *   its authors to correct, or not admitted: ReviewCorrectionModal; user's
 *   decision of 2026-11-20), with "Validar sin publicar" first under "Más".
 *   A transactional has no "Validar sin publicar": validating it always
 *   publishes it, since it replaces the amendments it groups, which are
 *   public;
 * - validated but kept private: "Publicar";
 * - a transactional waiting for the main authors of the amendments it would
 *   replace: none, its status line names who still has to answer;
 * - late and waiting for the assembly: "Tratarla" (main), "No tratarla" and,
 *   under "Más", "Publicar ya" while it is private.
 * Its kind shows next to its code when it is not the usual content kind
 * ("De forma"), and whoever reviews amendments finds "Pasar a enmienda de
 * forma" (or "de contenido") under "Más", in any of those stages.
 * The main author is named first, then the co-authors. A transactional
 * lists the amendments it groups once the parent has loaded their codes.
 * The parent runs every action. The selection checkbox shows only when the
 * list has several amendments to act on; it is disabled, with the reason
 * under it, while another selected transactional groups some of the same
 * amendments (`selectBlockedBy`). Its code is an h5, or an h6 inside a
 * subgroup with its own h5 heading (`headingLevel`), and a link to the
 * amendment on its document page, in a new tab (`documentPath`, UXS-18). Every action names the
 * amendment it acts on through `aria-describedby`, so a list of buttons does
 * not read several identical "Publicar".
 */
const props = withDefaults(
  defineProps<{
    amendment: AmendmentDto;
    /** Blocks of the document's published text; null while loading. */
    base: Block[] | null;
    baseLoading?: boolean;
    /** The action running on this amendment, if any. */
    busy?: ReviewAmendmentAction | null;
    /** Another action is running elsewhere: keep the buttons quiet. */
    disabled?: boolean;
    /** Several amendments of the list can be acted on at once. */
    multiSelect?: boolean;
    /**
     * Codes of the amendments a transactional groups ("CEUM 4"), in its
     * order; null until the parent has them.
     */
    sourceLabels?: { id: string; label: string }[] | null;
    /**
     * Code of the selected transactional that groups some of the same
     * amendments: this one cannot be selected with it. Null otherwise.
     */
    selectBlockedBy?: string | null;
    /** h5 under the document's h4, h6 inside a subgroup's h5. */
    headingLevel?: 5 | 6;
    /** The document had its final vote: its amendments keep their kind. */
    documentVoted?: boolean;
    /**
     * Localized path of the document page: the code opens the amendment
     * there, in a new tab so the queue stays as it is (UXS-18). Null: the
     * code is plain text.
     */
    documentPath?: string | null;
  }>(),
  {
    documentVoted: false,
    documentPath: null,
    baseLoading: false,
    busy: null,
    disabled: false,
    multiSelect: false,
    sourceLabels: null,
    selectBlockedBy: null,
    headingLevel: 5,
  },
);

const selected = defineModel<boolean>("selected", { default: false });
const emit = defineEmits<{ action: [action: ReviewAmendmentAction] }>();

const { t, locale } = useI18n();
const now = useAppNow();

const titleId = useId();
const blockedHintId = useId();
// The code's link opens a new tab and says so in its description, not in
// its name: the title feeds the card's name and every button's
// `aria-describedby`, which a hidden span left out (DRV-11, UXS-18).
const newTabHintId = useId();
const headingTag = computed(() => `h${props.headingLevel}`);

const label = computed(
  () => amendmentDisplayLabel(props.amendment) ?? t("review.amendments.noCode"),
);

type Stage = "validate" | "authors" | "publish" | "late" | null;

const stage = computed<Stage>(() => {
  if (isAwaitingAssembly(props.amendment)) return "late";
  if (isAwaitingValidation(props.amendment)) return "validate";
  if (isAwaitingAuthors(props.amendment)) return "authors";
  if (isAwaitingPublication(props.amendment)) return "publish";
  return null;
});

const canAct = computed(() => {
  switch (stage.value) {
    case "validate":
      return props.amendment.can.validate;
    case "publish":
      return props.amendment.can.publish;
    case "late":
      return canRecordAdmission(props.amendment);
    default:
      return false;
  }
});

const isPublic = computed(() => props.amendment.publishedAt !== null);

/** Its kind when it is not the usual content kind ("De forma"...). */
const kindLabel = computed(() =>
  props.amendment.kind === "partial"
    ? null
    : t(`amendment.kinds.${props.amendment.kind}`),
);

/** Those who review amendments move it between form and content. */
const reclassifyTo = computed(() =>
  props.amendment.can.review &&
  canReclassifyAmendment(props.amendment, props.documentVoted)
    ? reclassifyTarget(props.amendment.kind)
    : null,
);
const isTransactional = computed(
  () => props.amendment.kind === "transactional",
);

/** Main authors who still have to answer, while it waits for them. */
const missing = computed(() =>
  stage.value === "authors" ? missingAuthors(props.amendment) : [],
);

/**
 * The main author, who answers transactionals over this amendment, named
 * first; the server lists it first too, which covers a missing id.
 */
const mainAuthor = computed(
  () =>
    props.amendment.authors.find(
      (author) => author.id === props.amendment.mainAuthorId,
    ) ??
    props.amendment.authors[0] ??
    null,
);
const coAuthors = computed(() =>
  props.amendment.authors.filter(
    (author) => author.id !== mainAuthor.value?.id,
  ),
);

/** The codes of what a transactional groups, once they are known. */
const sources = computed(() =>
  isTransactional.value ? (props.sourceLabels ?? []) : [],
);

/** What happens next, in one sentence. */
const stateSentence = computed(() => {
  switch (stage.value) {
    case "publish":
      return t("review.amendments.validatedHidden");
    case "authors":
      return t("review.amendments.awaitingAuthors");
    case "late":
      return isPublic.value
        ? t("review.late.waitingPublic")
        : t("review.late.waitingPrivate");
    default:
      return t("review.amendments.waiting");
  }
});

const stateIcon = computed(() => {
  switch (stage.value) {
    case "publish":
      return "i-lucide-lock";
    case "authors":
      return "i-lucide-hourglass";
    case "late":
      return "i-lucide-scale";
    default:
      return "i-lucide-eye-off";
  }
});

/** Late ones still need the assembly's decision once validated. */
const lateNote = computed(
  () =>
    props.amendment.late &&
    props.amendment.admission === "pending" &&
    stage.value === "validate",
);

/**
 * Its authors already accepted a transactional that reaches validation:
 * validating it is what makes it replace the amendments it groups.
 */
const replacesNote = computed(
  () => isTransactional.value && stage.value === "validate",
);

const sentRelative = computed(() =>
  props.amendment.submittedAt
    ? formatRelative(props.amendment.submittedAt, {
        locale: locale.value,
        now: now.value,
      })
    : "",
);
const sentAbsolute = computed(() =>
  formatDateTime(props.amendment.submittedAt, {
    locale: locale.value,
    style: "long",
  }),
);

const changesOpen = ref(true);

/** Shown with the checkbox only: the reason it cannot be selected now. */
const selectBlocked = computed(
  () => props.multiSelect && canAct.value && props.selectBlockedBy !== null,
);

/**
 * Validating without publishing goes first under "Más", with what it does
 * as the entry's description (a tooltip never opens on a touch screen), so
 * three actions stay in view (M-071). Not for a transactional nor a formal
 * one: they are always published when validated.
 */
const canValidateOnly = computed(
  () =>
    canAct.value &&
    stage.value === "validate" &&
    !alwaysPublishedOnValidation(props.amendment.kind),
);

/**
 * The justification is cut at four lines, with "Ver más" only when it
 * passes them (measured while cut, so the width decides), so the actions
 * are not left behind a long one (M-071).
 */
const justificationId = useId();
const justificationEl = useTemplateRef<HTMLElement>("justificationEl");
const justificationOpen = ref(false);
const justificationLong = ref(false);
function measureJustification(): void {
  const element = justificationEl.value;
  if (!element || justificationOpen.value) return;
  justificationLong.value = element.scrollHeight > element.clientHeight + 1;
}
useResizeObserver(justificationEl, measureJustification);
watch(
  () => props.amendment.justification,
  () => void nextTick(measureJustification),
);

const moreItems = computed<DropdownMenuItem[]>(() => {
  const items: DropdownMenuItem[] = [];
  if (canValidateOnly.value) {
    items.push({
      label: t("review.amendments.validateOnly"),
      description: t("review.amendments.validateOnlyHelp"),
      icon: "i-lucide-eye-off",
      disabled: props.disabled,
      onSelect: () => emit("action", "validate_only"),
    });
  }
  if (
    canAct.value &&
    stage.value === "late" &&
    !isPublic.value &&
    props.amendment.can.publish
  ) {
    items.push({
      label: t("review.late.publishNow"),
      description: t("review.late.publishNowHelp"),
      icon: "i-lucide-megaphone",
      disabled: props.disabled,
      onSelect: () => emit("action", "publish"),
    });
  }
  // Validated and private: its validation can be taken back, or it goes
  // back to its authors with a note. Public or late ones do it from their
  // detail, which asks first.
  if (stage.value === "publish" && props.amendment.can.unvalidate) {
    items.push(
      {
        label: t("amendment.validationUndo.undo"),
        description: t("review.amendments.unvalidateHelp"),
        icon: "i-lucide-badge-x",
        disabled: props.disabled,
        onSelect: () => emit("action", "unvalidate"),
      },
      {
        label: t("amendment.validationUndo.correct"),
        description: t("review.amendments.correctValidatedHelp"),
        icon: "i-lucide-message-square-warning",
        disabled: props.disabled,
        onSelect: () => emit("action", "correction"),
      },
    );
  }
  if (reclassifyTo.value) {
    items.push({
      label: t(`amendment.reclassify.action.${reclassifyTo.value}`),
      description: t("review.amendments.reclassifyHelp"),
      icon: "i-lucide-tags",
      disabled: props.disabled,
      onSelect: () => emit("action", "reclassify"),
    });
  }
  return items;
});

const moreBusy = computed(
  () =>
    props.busy === "reclassify" ||
    props.busy === "unvalidate" ||
    props.busy === "validate_only" ||
    (stage.value === "publish" && props.busy === "correction") ||
    (stage.value === "late" && props.busy === "publish"),
);
</script>

<template>
  <article
    class="border-default bg-default space-y-3 rounded-lg border p-3 sm:p-4"
    :class="selected ? 'ring-primary border-primary ring-1' : ''"
    :aria-labelledby="titleId"
  >
    <div class="flex items-start gap-3">
      <UCheckbox
        v-if="multiSelect && canAct"
        v-model="selected"
        class="mt-0.5"
        :ui="SELECT_TOUCH_UI"
        :disabled="selectBlocked"
        :aria-label="t('review.amendments.select', { label })"
        :aria-describedby="selectBlocked ? blockedHintId : undefined"
      />
      <div class="min-w-0 flex-1 space-y-1">
        <div class="flex flex-wrap items-center gap-1.5">
          <component
            :is="headingTag"
            :id="titleId"
            class="text-highlighted font-semibold tabular-nums"
          >
            <NuxtLink
              v-if="documentPath"
              :to="{ path: documentPath, query: { enmienda: amendment.id } }"
              target="_blank"
              rel="noopener"
              :aria-describedby="newTabHintId"
              class="focus-visible:outline-primary rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
              >{{ label }}</NuxtLink
            >
            <template v-else>{{ label }}</template>
          </component>
          <span v-if="documentPath" :id="newTabHintId" hidden>{{
            t("document.file.opensNewTab")
          }}</span>
          <UBadge
            v-if="kindLabel"
            color="neutral"
            variant="outline"
            size="md"
            :label="kindLabel"
          />
          <UBadge
            v-if="amendment.late"
            color="warning"
            variant="subtle"
            size="md"
            icon="i-lucide-clock-alert"
            :label="t('amendment.late')"
          />
          <UBadge
            v-if="stage === 'late' && isPublic"
            color="neutral"
            variant="subtle"
            size="md"
            icon="i-lucide-eye"
            :label="t('review.late.public')"
          />
        </div>
        <div class="flex flex-wrap items-center gap-1.5 text-sm">
          <span class="text-muted">{{
            t("review.amendments.presentedBy")
          }}</span>
          <template v-if="mainAuthor">
            <CommonMemberBadge :member="mainAuthor" show-name wrap />
            <template v-if="coAuthors.length > 0">
              <span class="text-muted">{{ t("review.togetherWith") }}</span>
              <CommonMemberBadge
                v-for="author in coAuthors"
                :key="author.id"
                :member="author"
              />
            </template>
          </template>
          <span v-else class="text-dimmed">{{ t("review.noPresenter") }}</span>
        </div>
        <div
          v-if="isTransactional && amendment.sourceIds.length > 0"
          class="flex flex-wrap items-center gap-1.5 text-sm"
        >
          <span class="text-muted">{{
            t(
              "review.amendments.groupsAmendments",
              { count: amendment.sourceIds.length },
              amendment.sourceIds.length,
            )
          }}</span>
          <!-- Each opens a preview, and from it its amendment. -->
          <UBadge
            v-for="source in sources"
            :key="source.id"
            color="neutral"
            variant="outline"
            size="md"
            class="tabular-nums"
          >
            <AmendmentCodeLinks
              :ids="[source.id]"
              :label-of="() => source.label"
            />
          </UBadge>
        </div>
        <p v-if="amendment.submittedAt" class="text-muted text-sm">
          {{ t("review.amendments.sent") }}
          <time :datetime="amendment.submittedAt" :title="sentAbsolute">{{
            sentRelative
          }}</time>
        </p>
      </div>
    </div>

    <!-- Why its checkbox is disabled: visible, not a tooltip, for phones. -->
    <p
      v-if="selectBlocked"
      :id="blockedHintId"
      class="text-muted flex items-start gap-1.5 text-sm"
    >
      <UIcon
        name="i-lucide-info"
        class="mt-0.5 size-4 shrink-0"
        aria-hidden="true"
      />
      <span>{{
        t("review.amendments.sharesSourcesWith", { label: selectBlockedBy })
      }}</span>
    </p>

    <!-- Waiting for its authors: who is missing is the whole status. -->
    <div
      v-if="missing.length > 0"
      class="flex flex-wrap items-center gap-1.5 text-sm"
    >
      <UIcon
        :name="stateIcon"
        class="text-muted size-4 shrink-0"
        aria-hidden="true"
      />
      <span class="text-muted">{{
        t("review.amendments.missingAuthors", missing.length)
      }}</span>
      <CommonMemberBadge
        v-for="author in missing"
        :key="author.id"
        :member="author"
        :show-name="missing.length <= 3"
        wrap
      />
    </div>
    <p
      v-else
      class="flex items-start gap-1.5 text-sm"
      :class="stage === 'late' ? 'text-highlighted font-medium' : 'text-muted'"
    >
      <UIcon
        :name="stateIcon"
        class="mt-0.5 size-4 shrink-0"
        :class="stage === 'late' ? 'text-warning' : ''"
        aria-hidden="true"
      />
      <span>{{ stateSentence }}</span>
    </p>
    <p
      v-if="lateNote"
      class="text-warning flex items-start gap-1.5 text-sm font-medium"
    >
      <UIcon
        name="i-lucide-clock-alert"
        class="mt-0.5 size-4 shrink-0"
        aria-hidden="true"
      />
      <span>{{ t("review.amendments.lateNote") }}</span>
    </p>
    <p v-if="replacesNote" class="text-muted flex items-start gap-1.5 text-sm">
      <UIcon
        name="i-lucide-git-merge"
        class="mt-0.5 size-4 shrink-0"
        aria-hidden="true"
      />
      <span>{{ t("review.amendments.replacesOnValidate") }}</span>
    </p>

    <UCollapsible v-model:open="changesOpen" class="space-y-2">
      <UButton
        color="neutral"
        variant="link"
        size="sm"
        class="px-0"
        :trailing-icon="
          changesOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'
        "
        :label="t('amendment.detail.changes')"
        :aria-describedby="titleId"
      />
      <template #content>
        <AmendmentGlobalReplace
          v-slot="{ ops: shownOps }"
          :amendment="amendment"
          :base="base"
        >
          <div class="border-default rounded-md border p-2 sm:p-3">
            <div
              v-if="base === null && baseLoading"
              class="space-y-2"
              role="status"
            >
              <span class="sr-only">{{
                t("review.amendments.loadingText")
              }}</span>
              <USkeleton aria-hidden="true" class="h-4 w-full" />
              <USkeleton aria-hidden="true" class="h-4 w-3/4" />
            </div>
            <p v-else-if="base === null" class="text-muted text-sm">
              {{ t("review.amendments.textUnavailable") }}
            </p>
            <ContentAmendmentDiff
              v-else
              :id="amendment.id"
              :base="base"
              :ops="shownOps"
            />
          </div>
        </AmendmentGlobalReplace>
      </template>
    </UCollapsible>

    <div class="space-y-1">
      <p class="text-highlighted text-sm font-medium">
        {{ t("amendment.detail.justification") }}
      </p>
      <template v-if="amendment.justification">
        <p
          :id="justificationId"
          ref="justificationEl"
          class="content-font text-default text-sm break-words whitespace-pre-line"
          :class="justificationOpen ? '' : 'line-clamp-4'"
          :lang="CONTENT_LANG"
        >
          {{ amendment.justification }}
        </p>
        <UButton
          v-if="justificationLong"
          color="neutral"
          variant="link"
          size="xs"
          class="px-0"
          :label="
            justificationOpen
              ? t('review.amendments.justificationLess')
              : t('review.amendments.justificationMore')
          "
          :aria-expanded="justificationOpen"
          :aria-controls="justificationId"
          @click="justificationOpen = !justificationOpen"
        />
      </template>
      <p v-else class="text-muted text-sm">
        {{ t("amendment.detail.noJustification") }}
      </p>
    </div>

    <div v-if="canAct || moreItems.length > 0" class="flex flex-wrap gap-2">
      <template v-if="canAct && stage === 'validate'">
        <UButton
          icon="i-lucide-check-check"
          :label="t('review.amendments.validatePublish')"
          :aria-describedby="titleId"
          :loading="busy === 'validate_publish'"
          :disabled="disabled && busy !== 'validate_publish'"
          @click="emit('action', 'validate_publish')"
        />
        <UButton
          color="neutral"
          variant="outline"
          icon="i-lucide-undo-2"
          :label="t('review.amendments.sendBack')"
          :aria-describedby="titleId"
          :loading="busy === 'correction'"
          :disabled="disabled && busy !== 'correction'"
          @click="emit('action', 'correction')"
        />
      </template>
      <UButton
        v-else-if="canAct && stage === 'publish'"
        icon="i-lucide-megaphone"
        :label="t('review.amendments.publish')"
        :aria-describedby="titleId"
        :loading="busy === 'publish'"
        :disabled="disabled && busy !== 'publish'"
        @click="emit('action', 'publish')"
      />
      <template v-else-if="canAct && stage === 'late'">
        <UButton
          icon="i-lucide-check"
          :label="t('review.late.treat')"
          :aria-describedby="titleId"
          :loading="busy === 'admit'"
          :disabled="disabled && busy !== 'admit'"
          @click="emit('action', 'admit')"
        />
        <UButton
          color="neutral"
          variant="outline"
          icon="i-lucide-x"
          :label="t('review.late.notTreat')"
          :aria-describedby="titleId"
          :loading="busy === 'inadmit'"
          :disabled="disabled && busy !== 'inadmit'"
          @click="emit('action', 'inadmit')"
        />
      </template>
      <UDropdownMenu
        v-if="moreItems.length > 0"
        :items="moreItems"
        :content="{ align: 'start' }"
      >
        <UButton
          color="neutral"
          variant="ghost"
          icon="i-lucide-ellipsis"
          :label="t('review.more')"
          :aria-describedby="titleId"
          :loading="moreBusy"
          :disabled="disabled && !moreBusy"
        />
      </UDropdownMenu>
    </div>
  </article>
</template>
