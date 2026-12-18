<script setup lang="ts">
import { recordsResults, notesSpeakers } from "~~/shared/utils/permissionRules";
import type {
  AmendmentDto,
  ControlSheetDto,
  LiveStateDto,
  MemberDto,
} from "~~/shared/types/api";
import {
  DEFAULT_AMENDMENT_SORT,
  DEFAULT_GENERAL_SORT,
} from "~/composables/control-sheet/-filters";
import type { SheetRowDocument } from "~/composables/control-sheet/-model";
import type { SheetPanelSubject } from "~/composables/control-sheet/-sheetView";
import { useControlSheetAmendments } from "~/composables/control-sheet/useControlSheetAmendments";
import { useControlSheetExcel } from "~/composables/control-sheet/useControlSheetExcel";
import { useControlSheetFilters } from "~/composables/control-sheet/useControlSheetFilters";
import { useControlSheetFollow } from "~/composables/control-sheet/useControlSheetFollow";
import { useControlSheetLayout } from "~/composables/control-sheet/useControlSheetLayout";
import { useControlSheetLive } from "~/composables/control-sheet/useControlSheetLive";
import { useControlSheetPackage } from "~/composables/control-sheet/useControlSheetPackage";
import { useControlSheetPanel } from "~/composables/control-sheet/useControlSheetPanel";
import { useControlSheetPreview } from "~/composables/control-sheet/useControlSheetPreview";
import { useControlSheetProjected } from "~/composables/control-sheet/useControlSheetProjected";
import { useControlSheetReturn } from "~/composables/control-sheet/useControlSheetReturn";
import { useControlSheetTreated } from "~/composables/control-sheet/useControlSheetTreated";
import { useControlSheetView } from "~/composables/control-sheet/useControlSheetView";
import { agendaItemPath } from "~/composables/document/agendaReturn";
import { openAmendmentPath } from "~/composables/document/documentLinks";
import { holdEarlyLive } from "~/composables/assembly/-liveWiring";
import { followLiveState } from "~/composables/live/-liveState";
import {
  keepLastGoodData,
  useStaleDataNotice,
} from "~/composables/fetch/lastGoodData";

/**
 * The control sheet of the assembly (hoja de control), for the Mesa, the
 * CEA, the Secretaría and the Presidencia (control_sheet:view or :edit):
 * «General», one row per agenda item with documents, and «Enmiendas», the
 * amendments of one document. It replaces the spreadsheet they kept during
 * the session and feeds the minutes (docs/control-sheet-plan.md).
 *
 * Everyone else who sees the assembly reads it too (user's decision of
 * 2026-11-19), only what is public (ControlSheetDto.can.internal false):
 * «General» and «Enmiendas» with whether each row was treated (its chips
 * and its order too) but without who spoke and the observations, the
 * presenter's answers once public, and neither «Turnos de palabra» nor
 * «Historial».
 *
 * The agenda comes from the hub (useAssemblyAgenda); the sheet's own answer
 * adds the final votes, the votes on items, the amendment counts and who
 * spoke. «Seguir el debate» opens what the Mesa has on screen and marks its
 * row; in «Enmiendas», the amendments of the document in debate. Each list
 * sorts by its columns and filters (-filters.ts), both kept in the query
 * next to the tab and the document. The tabs stay at hand while scrolling,
 * and «General» opens a document's amendments in «Enmiendas». Every
 * document and amendment opens in a floating window too («Vista previa»),
 * and coming back to the sheet (Back) finds it as it was left (-return.ts).
 *
 * The page reads the sheet, the live state and the agenda and composes the
 * controller of app/composables/control-sheet/ (ARQ-13), in the order its
 * watchers and hooks have always been registered.
 */

const { t } = useI18n();

const assemblyLabel = useAssemblyLabel();
const api = useApi();
const toast = useToast();
const { can, member: meMember } = useMe();
/** The reader's member: «Mis enmiendas» filters by it (UXM-13). */
const ownMemberId = computed(() => meMember.value?.id ?? null);
const {
  assembly,
  apiBase,
  sectionPath,
  onLive,
  onLiveState,
  live: liveStream,
} = useCurrentAssembly();

useHead({
  title: () =>
    [t("controlSheet.title"), assemblyLabel(assembly.value)]
      .filter(Boolean)
      .join(" · "),
});

/**
 * Recording results from the sheet, never projected (the Mesa and
 * assembly:vote_result; user's decision of 2026-11-19).
 */
const canRecordResults = computed(() => recordsResults(can));

/** Noting who spoke (the Mesa and session:record_speakers). */
const canNoteSpeakers = computed(() => notesSpeakers(can));
/** Notes are taken from the convocation until the assembly closes. */
const speakerNotesOpen = computed(
  () =>
    assembly.value?.status === "convened" ||
    assembly.value?.status === "in_session",
);

const sheetFetch = useReadFetch<ControlSheetDto>(
  () => `${apiBase.value}/control-sheet`,
  {
    key: computed(() => `control-sheet-${assembly.value?.id ?? "none"}`),
    dedupe: "defer",
  },
);
const { data: sheet, stale } = keepLastGoodData(sheetFetch, {
  resetOn: () => assembly.value?.id,
});
useStaleDataNotice(stale);

/**
 * The live state in order (`updatedAt`): pushed on the stream after each
 * move of the Mesa (onLiveState), read on a poll, a reconnection or when
 * no push covered a batch.
 */
const liveFollower = followLiveState({
  apply: (state) => {
    liveState.value = state;
  },
});
onScopeDispose(liveFollower.dispose);
const liveFetch = useReadFetch<LiveStateDto>(
  () => `${apiBase.value}/live-state`,
  {
    key: computed(() => `control-sheet-live-${assembly.value?.id ?? "none"}`),
    dedupe: "defer",
    // A push that overtook the read stays.
    transform: (state: LiveStateDto) => liveFollower.fetched(state) ?? state,
  },
);
// A failed read (a Wi-Fi blip) keeps the last good live state, as the other
// readers do (ARQ-22); the shared stale-data toast says it once.
const { data: liveState, stale: liveStale } = keepLastGoodData(liveFetch, {
  resetOn: () => assembly.value?.id,
});
useStaleDataNotice(liveStale);

const agenda = useAssemblyAgenda();
// The page's live handler is registered far below, after this await
// (useControlSheetLive); a batch that arrives meanwhile is held and handed
// to it then (holdEarlyLive), or the sheet would miss it until the next
// event. The agenda follows the stream on its own (useAssemblyAgenda).
const registerLive = holdEarlyLive(onLive);
await Promise.all([sheetFetch, liveFetch, agenda]);
// What the page holds is the state to beat; a push that came while the
// page loaded is handed over now, and kept only if newer than that read
// (`replay`).
liveFollower.fetched(liveState.value ?? null);
onLiveState(liveFollower.pushed);

/**
 * Every member, inactive ones too, for the card a presenter's tag opens
 * (its university and avatar), under the list's shared key, which the
 * cards and the history read too (ARQ-23). Lazy: the tags show without it.
 */
const membersFetch = useMembers("all");
const membersById = computed<ReadonlyMap<string, MemberDto>>(
  () =>
    new Map(
      (membersFetch.data.value ?? []).map((member) => [member.id, member]),
    ),
);

const live = computed(() => liveState.value ?? null);

/** What the rows read as projected (HOJ-9): the last read, then what was seen. */
const projectedAmendmentIds = useControlSheetProjected({
  assembly,
  live,
  sheet,
});
/** A sheet key: its notes, turns and history (ControlSheetDto.can). */
const internal = computed(() => sheet.value?.can.internal ?? false);
const items = computed(() => agenda.data.value?.items ?? []);
const agendaDocuments = computed(() => agenda.data.value?.documents ?? []);

/** The sticky tabs and the rows on the screen (template refs included). */
const {
  tabsAnchor,
  tabsBar,
  scrollArea,
  barBottom,
  rowBoxes,
  scrollToTabs,
  shownRow,
  rowInView,
  scrollToRow,
} = useControlSheetLayout();

// Tabs and the document of «Enmiendas» live in the query ----------------------

const {
  follow,
  tab,
  tabQueries,
  currentSheetQuery,
  tabQuery,
  tabItems,
  documentOptions,
  amendmentCounts,
  debateDocument,
  amendmentPanelDocumentId,
  selectedDocument,
  selectItems,
  selectedDocumentId,
  documentNeighbours,
  neighbourLabels,
  leaveDebateFor,
  selectedTrail,
  trailLabel,
} = useControlSheetView({
  assembly,
  internal,
  live,
  sheet,
  items,
  agendaDocuments,
  scrollToTabs,
  // The search box is the filters' (below); only called on a tab change.
  clearSearchBox: () => clearSearchBox(),
});

// Amendments of the chosen document ---------------------------------------------

const {
  amendmentsUrl,
  amendmentsFetch,
  keptAmendments,
  amendmentsData,
  generalRows,
  presentingSelected,
  presentsAny,
  amendmentRows,
} = useControlSheetAmendments({
  api,
  apiBase,
  selectedDocument,
  items,
  agendaDocuments,
  sheet,
  live,
  projectedAmendmentIds,
  ownMemberId,
});

// Excel export -------------------------------------------------------------------

const { exporting, exportExcel } = useControlSheetExcel({
  api,
  assembly,
  assemblyLabel,
  apiBase,
  sheet,
  live,
  internal,
  generalRows,
  projectedAmendmentIds,
  documentOptions,
});

// Sorting and filtering, kept in the query ------------------------------------

/**
 * The row panel: whether it is open and what it shows, by id, so a refetch
 * brings its row up to date. The lists keep its row whatever the filters.
 */
const panelOpen = ref(false);
const panelSubject = ref<SheetPanelSubject | null>(null);

const {
  showPositions,
  generalSort,
  generalView,
  amendmentSort,
  amendmentView,
  generalGroups,
  amendmentGroups,
  onGeneralFilter,
  onAmendmentFilter,
  resetGeneral,
  resetAmendments,
  onGeneralSort,
  onAmendmentSort,
  searchDraft,
  clearSearchBox,
  clearGeneralFilters,
  clearAmendmentFilters,
  shownGeneral,
  shownAmendments,
  generalFlat,
  generalViewItems,
  amendmentViewItems,
  generalSortItems,
  amendmentSortItems,
  generalLeadItems,
  amendmentLeadItems,
  generalCount,
  amendmentCountText,
  generalActive,
  amendmentActive,
  listStatus,
} = useControlSheetFilters({
  tab,
  internal,
  live,
  selectedDocument,
  generalRows,
  amendmentRows,
  presentsAny,
  presentingSelected,
  ownMemberId,
  panelOpen,
  panelSubject,
});

// The download of what a list shows -------------------------------------------------

const {
  packageOpen,
  packagePreset,
  generalPackageDocuments,
  openGeneralPackage,
  openAmendmentsPackage,
} = useControlSheetPackage({ selectedDocument, shownGeneral, shownAmendments });

// The row panel ------------------------------------------------------------------

const {
  canEdit,
  canModerate,
  ownNotes,
  refreshOwnNotes,
  panelOwnNotes,
  panelTarget,
  openItem,
  openAmendment,
  reopenPanel,
  followWait,
  onItemSaved,
  onVoteChanged,
  headcounts,
  voteContext,
  onAmendmentSaved,
  panelDocument,
  panelFinalVoted,
  onPositionSaved,
  onResultChanged,
  onSpeakersUpdated,
} = useControlSheetPanel({
  api,
  toast,
  assembly,
  apiBase,
  sectionPath,
  sheet,
  sheetFetch,
  items,
  agendaDocuments,
  generalRows,
  amendmentRows,
  panelOpen,
  panelSubject,
  amendmentPanelDocumentId,
  selectedDocument,
  documentOptions,
  keptAmendments,
  amendmentsUrl,
  amendmentsFetch,
  leaveDebateFor,
  tabQuery,
  // Following is set up below; only called once a panel closes.
  followDebate: () => void followDebate(),
});

// Marking «Tratado» from the panel ----------------------------------------------

const { treatedPending, panelTreatedPending, onPanelTreated } =
  useControlSheetTreated({
    api,
    toast,
    apiBase,
    canModerate,
    panelSubject,
    panelTarget,
    onItemSaved,
    onAmendmentSaved,
  });

function documentPath(document: SheetRowDocument): string {
  return sectionPath(`documentos/${encodeURIComponent(document.slug)}`);
}

function amendmentPath(amendment: AmendmentDto): string {
  const document = selectedDocument.value;
  if (!document) return sectionPath("documentos");
  return openAmendmentPath(
    sectionPath(`documentos/${encodeURIComponent(document.slug)}`),
    amendment.id,
  );
}

// The floating preview -------------------------------------------------------

const {
  previewDocumentId,
  previewAmendment,
  previewFetchId,
  previewFetch,
  previewDocument,
  previewFailed,
  previewLoading,
  previewDocumentOpen,
  previewDocumentPath,
  openDocumentPreview,
  openAmendmentPreview,
  previewAmendmentId,
  previewRows,
  previewNoteRows,
} = useControlSheetPreview({
  api,
  apiBase,
  sectionPath,
  agendaDocuments,
  selectedDocument,
  amendmentsData,
  amendmentRows,
  shownAmendments,
});

// Live -----------------------------------------------------------------------

const { refreshSheet } = useControlSheetLive({
  registerLive,
  liveStream,
  sheet,
  sheetFetch,
  liveFetch,
  amendmentsUrl,
  amendmentsFetch,
  selectedDocument,
  previewFetchId,
  previewFetch,
  headcounts,
});

// Following the debate ----------------------------------------------------------

const { followHold, followDebate, toggleFollow } = useControlSheetFollow({
  assembly,
  live,
  follow,
  tab,
  tabItems,
  tabQuery,
  debateDocument,
  selectedDocument,
  documentOptions,
  amendmentRows,
  shownGeneral,
  membersById,
  panelOpen,
  panelSubject,
  amendmentPanelDocumentId,
  followWait,
  tabsBar,
  scrollArea,
  shownRow,
  rowInView,
  scrollToRow,
});

// Back to where the reader left it (-return.ts) -------------------------------

const { documentField, openDocumentAmendments } = useControlSheetReturn({
  assembly,
  live,
  follow,
  tab,
  tabQueries,
  currentSheetQuery,
  tabQuery,
  documentOptions,
  leaveDebateFor,
  amendmentsData,
  searchDraft,
  scrollArea,
  rowBoxes,
  barBottom,
  scrollToTabs,
  followDebate,
  followHold,
});

// Only the first load shows skeletons: refetches keep the sheet in place.
const loading = computed(
  () =>
    (sheetFetch.pending.value && !sheet.value) ||
    (agenda.pending.value && !agenda.data.value),
);
const failed = computed(() => Boolean(sheetFetch.error.value) && !sheet.value);
</script>

<template>
  <div v-if="assembly" class="space-y-6">
    <div
      ref="tabsAnchor"
      class="flex flex-wrap items-start justify-between gap-3"
    >
      <div class="min-w-0 space-y-1">
        <!-- Below lg the introduction waits behind a button by the title, so
             the rows start higher up on a phone (M-086). -->
        <div class="flex items-center gap-1">
          <h2 class="text-highlighted text-xl font-semibold">
            {{ t("controlSheet.title") }}
          </h2>
          <UPopover>
            <UButton
              color="neutral"
              variant="ghost"
              size="sm"
              icon="i-lucide-info"
              class="lg:hidden"
              :aria-label="t('controlSheet.about')"
            />
            <template #content>
              <p class="text-default max-w-xs p-3 text-sm">
                {{
                  t(
                    internal
                      ? "controlSheet.intro"
                      : "controlSheet.introPublic",
                  )
                }}
              </p>
            </template>
          </UPopover>
        </div>
        <p class="text-muted hidden max-w-3xl text-sm lg:block">
          {{ t(internal ? "controlSheet.intro" : "controlSheet.introPublic") }}
        </p>
      </div>
      <!-- The whole sheet as an Excel workbook, whichever tab is open; only
           its icon below sm, its name still read out. -->
      <UButton
        v-if="!loading && !failed"
        color="neutral"
        variant="outline"
        icon="i-lucide-file-spreadsheet"
        :label="t('controlSheet.export.button')"
        :ui="{ label: 'max-sm:sr-only' }"
        :loading="exporting"
        data-testid="sheet-export-excel"
        @click="exportExcel"
      />
    </div>

    <div v-if="loading" class="space-y-3" role="status">
      <span class="sr-only">{{ t("controlSheet.loading") }}</span>
      <USkeleton
        v-for="n in 4"
        :key="n"
        aria-hidden="true"
        class="h-16 w-full"
      />
    </div>

    <UAlert
      v-else-if="failed"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      :title="t('controlSheet.loadError')"
      :actions="[
        {
          label: t('controlSheet.retry'),
          color: 'error',
          variant: 'outline',
          onClick: () => refreshSheet(),
        },
      ]"
      role="alert"
    />

    <template v-else>
      <!--
        The tabs stick to the top of the scroll area (its padding is what the
        negative offset takes back), so changing tab never needs scrolling
        up. The heading above them tells whether they are stuck.
      -->
      <div
        ref="tabsBar"
        class="bg-default sticky -top-4 z-20 flex flex-nowrap items-center justify-between gap-x-3 gap-y-1 pt-1 sm:-top-6 sm:flex-wrap"
      >
        <UTabs
          v-model="tab"
          :items="tabItems"
          :content="false"
          variant="link"
          class="min-w-0 max-sm:flex-1"
          :ui="{
            list: 'max-sm:overflow-x-auto max-sm:overflow-y-hidden',
            indicator: 'max-sm:bottom-0',
            trigger: 'max-sm:shrink-0 max-lg:min-h-11',
            label: 'max-sm:overflow-visible max-sm:whitespace-nowrap',
          }"
          :aria-label="t('controlSheet.tabs.label')"
        >
          <template #default="{ item }">
            <template v-if="item.short">
              <span class="sm:hidden">{{ item.short }}</span>
              <span class="max-sm:hidden">{{ item.label }}</span>
            </template>
            <template v-else>{{ item.label }}</template>
          </template>
        </UTabs>
        <!-- One button in the bar that stays on top (user's decision of
             2026-11-20); since M-124 a toggle with one name and aria-pressed
             (the switching «Siguiendo el debate» / «Seguir el debate» of that
             decision gave way to it), pressed while the sheet follows the
             debate (its colour and tooltip say so), which takes it back
             there when it does not. Only its icon below sm, so the bar keeps
             to one row on a phone; below sm the tabs scroll sideways in
             their strip instead of cutting their labels (M-085). -->
        <UTooltip
          :text="
            follow
              ? t('controlSheet.followingHint')
              : t('controlSheet.followHint')
          "
        >
          <UButton
            :color="follow ? 'primary' : 'neutral'"
            :variant="follow ? 'soft' : 'outline'"
            size="sm"
            icon="i-lucide-radio"
            :label="t('controlSheet.follow')"
            :ui="{ label: 'max-sm:sr-only' }"
            class="shrink-0"
            :aria-pressed="follow"
            @click="toggleFollow"
          />
        </UTooltip>
      </div>

      <template v-if="tab === 'general'">
        <CommonEmptyState
          v-if="generalRows.length === 0"
          icon="i-lucide-sheet"
          :title="t('controlSheet.emptyTitle')"
          :description="t('controlSheet.emptyDescription')"
          variant="outline"
        />
        <template v-else>
          <ControlSheetToolbar
            v-model:search="searchDraft"
            v-model:view="generalView"
            v-model:sort="generalSort"
            :search-label="t('controlSheet.filters.search')"
            :search-placeholder="
              t(
                internal
                  ? 'controlSheet.filters.searchGeneral'
                  : 'controlSheet.filters.searchGeneralPublic',
              )
            "
            :views="generalViewItems"
            :views-label="t('controlSheet.filters.viewsGeneral')"
            :groups="generalGroups"
            :sort-items="generalSortItems"
            :lead-items="generalLeadItems"
            :fallback="DEFAULT_GENERAL_SORT"
            :active="generalActive"
            :count="generalActive > 0 ? generalCount : null"
            :status="listStatus"
            @filter="onGeneralFilter"
            @reset="resetGeneral"
          >
            <template #actions>
              <UButton
                v-if="generalPackageDocuments.length > 0"
                icon="i-lucide-folder-down"
                color="neutral"
                variant="ghost"
                size="sm"
                class="max-lg:min-h-10 max-lg:text-sm"
                :label="t('controlSheet.download.button')"
                :aria-label="t('controlSheet.download.general')"
                data-testid="sheet-download-general"
                @click="openGeneralPackage"
              />
            </template>
          </ControlSheetToolbar>
          <!-- A heading in debate is shown even when no item row is. -->
          <CommonEmptyState
            v-if="shownGeneral.length === 0"
            icon="i-lucide-search-x"
            :title="t('controlSheet.filters.noMatchesTitle')"
            :description="t('controlSheet.filters.noMatchesDescription')"
            variant="outline"
          >
            <template #action>
              <UButton
                color="neutral"
                variant="outline"
                icon="i-lucide-filter-x"
                :label="t('controlSheet.filters.clear')"
                @click="clearGeneralFilters"
              />
            </template>
          </CommonEmptyState>
          <ControlSheetGeneral
            v-else
            :rows="shownGeneral"
            :document-path="documentPath"
            :members="membersById"
            :can-edit="canEdit || canModerate"
            :treated-pending="treatedPending"
            :sort="generalSort"
            :flat="generalFlat"
            :internal="internal"
            :amendment-counts="amendmentCounts"
            :own-notes="ownNotes"
            @open="openItem"
            @sort="onGeneralSort"
            @amendments="openDocumentAmendments"
            @own-amendments="
              (document) => openDocumentAmendments(document, true)
            "
            @preview="openDocumentPreview"
          />
        </template>
      </template>

      <template v-else-if="tab === 'amendments'">
        <CommonEmptyState
          v-if="documentOptions.length === 0"
          icon="i-lucide-file-pen-line"
          :title="t('controlSheet.document.noneTitle')"
          :description="t('controlSheet.document.none')"
          variant="outline"
        />
        <template v-else>
          <!-- From lg the selector and where the document sits share a row,
               so the rows start higher up (E-091). -->
          <div
            class="space-y-6 lg:grid lg:grid-cols-[minmax(0,36rem)_minmax(0,1fr)] lg:items-end lg:gap-x-6 lg:space-y-0"
          >
            <div class="flex max-w-3xl flex-wrap items-end gap-2">
              <UFormField
                ref="documentField"
                :label="t('controlSheet.document.label')"
                class="min-w-0 flex-1 basis-64"
              >
                <USelectMenu
                  v-model="selectedDocumentId"
                  :items="selectItems"
                  value-key="value"
                  :aria-label="
                    selectMenuLabel(
                      t('controlSheet.document.label'),
                      selectItems,
                      selectedDocumentId,
                    )
                  "
                  :search-input="
                    labelledSearch(t('controlSheet.document.search'))
                  "
                  :ui="{
                    value: 'whitespace-normal text-start',
                    itemLabel: 'whitespace-normal',
                    content: 'max-h-[min(60vh,32rem)]',
                  }"
                  class="w-full"
                />
              </UFormField>
              <UButton
                v-if="selectedDocument"
                color="neutral"
                variant="outline"
                icon="i-lucide-scan-eye"
                :label="t('controlSheet.preview.selected')"
                :ui="{ label: 'max-sm:sr-only' }"
                :aria-label="
                  t('controlSheet.preview.documentAria', {
                    title: selectedDocument.title,
                  })
                "
                @click="openDocumentPreview(selectedDocument)"
              />
              <!-- The documents before and after, without opening the list. At
                 either end the arrow says so but stays focusable
                 (aria-disabled), so the focus and its tooltip stay (E-135). -->
              <div v-if="documentOptions.length > 1" class="flex gap-1">
                <UTooltip :text="neighbourLabels.previous">
                  <UButton
                    color="neutral"
                    variant="outline"
                    icon="i-lucide-chevron-left"
                    :aria-disabled="!documentNeighbours.previous || undefined"
                    :aria-label="neighbourLabels.previous"
                    data-testid="sheet-document-previous"
                    @click="
                      documentNeighbours.previous &&
                      (selectedDocumentId = documentNeighbours.previous.id)
                    "
                  />
                </UTooltip>
                <UTooltip :text="neighbourLabels.next">
                  <UButton
                    color="neutral"
                    variant="outline"
                    icon="i-lucide-chevron-right"
                    :aria-disabled="!documentNeighbours.next || undefined"
                    :aria-label="neighbourLabels.next"
                    data-testid="sheet-document-next"
                    @click="
                      documentNeighbours.next &&
                      (selectedDocumentId = documentNeighbours.next.id)
                    "
                  />
                </UTooltip>
              </div>
            </div>
            <!--
              Where the document is in the agenda, and who answers its
              amendments: its main presenter.
            -->
            <dl
              v-if="selectedDocument"
              class="grid grid-cols-1 gap-x-3 gap-y-1.5 text-sm sm:grid-cols-[auto_1fr] sm:items-center"
            >
              <template v-if="selectedTrail.length > 0">
                <dt class="text-muted">
                  {{ t("controlSheet.documentItem") }}
                </dt>
                <dd>
                  <ol class="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                    <li
                      v-for="(step, index) in selectedTrail"
                      :key="step.id"
                      class="flex items-center gap-1.5"
                    >
                      <UIcon
                        v-if="index > 0"
                        name="i-lucide-chevron-right"
                        class="text-dimmed size-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <ULink
                        :to="agendaItemPath(sectionPath(), step)"
                        class="text-default underline-offset-2 hover:underline"
                        >{{ trailLabel(step) }}</ULink
                      >
                    </li>
                  </ol>
                </dd>
              </template>
              <dt class="text-muted">
                {{ t("controlSheet.documentPresenter") }}
              </dt>
              <dd class="flex flex-wrap items-center gap-2">
                <ControlSheetMemberTags
                  :main="
                    selectedDocument.proponent
                      ? [selectedDocument.proponent]
                      : []
                  "
                  :others="selectedDocument.coProponents"
                  :members="membersById"
                  :label="t('controlSheet.documentPresenter')"
                  :others-title="t('controlSheet.otherPresenters')"
                />
                <span v-if="!selectedDocument.proponent" class="text-dimmed">{{
                  t("controlSheet.proponentNone")
                }}</span>
              </dd>
            </dl>
          </div>
          <div
            v-if="amendmentsFetch.pending.value && !amendmentsData"
            class="space-y-3"
            role="status"
          >
            <span class="sr-only">{{ t("controlSheet.loading") }}</span>
            <USkeleton
              v-for="n in 3"
              :key="n"
              aria-hidden="true"
              class="h-14 w-full"
            />
          </div>
          <UAlert
            v-else-if="amendmentsFetch.error.value && !amendmentsData"
            color="error"
            variant="subtle"
            icon="i-lucide-circle-alert"
            :title="t('controlSheet.amendmentsLoadError')"
            :actions="[
              {
                label: t('controlSheet.retry'),
                color: 'error',
                variant: 'outline',
                onClick: () => {
                  void amendmentsFetch.refresh();
                },
              },
            ]"
            role="alert"
          />
          <p v-else-if="amendmentRows.length === 0" class="text-muted text-sm">
            {{ t("controlSheet.amendmentsEmpty") }}
          </p>
          <template v-else>
            <ControlSheetToolbar
              v-model:search="searchDraft"
              v-model:view="amendmentView"
              v-model:sort="amendmentSort"
              :search-label="t('controlSheet.filters.search')"
              :search-placeholder="t('controlSheet.filters.searchAmendments')"
              :views="amendmentViewItems"
              :views-label="t('controlSheet.filters.viewsAmendments')"
              :groups="amendmentGroups"
              :sort-items="amendmentSortItems"
              :lead-items="amendmentLeadItems"
              :fallback="DEFAULT_AMENDMENT_SORT"
              :active="amendmentActive"
              :count="amendmentActive > 0 ? amendmentCountText : null"
              :status="listStatus"
              @filter="onAmendmentFilter"
              @reset="resetAmendments"
            >
              <template #actions>
                <UButton
                  v-if="
                    selectedDocument?.status === 'published' &&
                    shownAmendments.length > 0
                  "
                  icon="i-lucide-folder-down"
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  class="max-lg:min-h-10 max-lg:text-sm"
                  :label="t('controlSheet.download.button')"
                  :aria-label="t('controlSheet.download.amendments')"
                  data-testid="sheet-download-amendments"
                  @click="openAmendmentsPackage"
                />
              </template>
            </ControlSheetToolbar>
            <CommonEmptyState
              v-if="shownAmendments.length === 0"
              icon="i-lucide-search-x"
              :title="t('controlSheet.filters.noMatchesAmendments')"
              :description="t('controlSheet.filters.noMatchesDescription')"
              variant="outline"
            >
              <template #action>
                <UButton
                  color="neutral"
                  variant="outline"
                  icon="i-lucide-filter-x"
                  :label="t('controlSheet.filters.clear')"
                  @click="clearAmendmentFilters"
                />
              </template>
            </CommonEmptyState>
            <ControlSheetAmendments
              v-else
              :rows="shownAmendments"
              :amendment-path="amendmentPath"
              :members="membersById"
              :can-edit="canEdit || canModerate"
              :treated-pending="treatedPending"
              :sort="amendmentSort"
              :internal="internal"
              :show-positions="showPositions"
              :own-notes="ownNotes"
              @open="openAmendment"
              @sort="onAmendmentSort"
              @preview="openAmendmentPreview"
            />
          </template>
        </template>
      </template>

      <ControlSheetTurns
        v-else-if="tab === 'turns'"
        :turns="sheet?.turns ?? []"
        :items="items"
      />

      <template v-else>
        <!-- Its first page loads with it (async setup): a skeleton meanwhile. -->
        <Suspense>
          <ControlSheetHistory :items="items" :documents="agendaDocuments" />
          <template #fallback>
            <div class="space-y-3" role="status">
              <span class="sr-only">{{ t("controlSheet.loading") }}</span>
              <USkeleton
                v-for="n in 4"
                :key="n"
                aria-hidden="true"
                class="h-12 w-full"
              />
            </div>
          </template>
        </Suspense>
      </template>
    </template>

    <ExportPackageDialog
      v-model:open="packageOpen"
      :api-base="apiBase"
      :preset="packagePreset"
    />

    <ControlSheetRowPanel
      v-model:open="panelOpen"
      :target="panelTarget"
      :api-base="apiBase"
      :can="{ internal, edit: canEdit, moderate: canModerate }"
      :treated-pending="panelTreatedPending"
      :vote-context="voteContext"
      :document="panelDocument"
      :speaker-turns="sheet?.turns ?? []"
      :members="membersById"
      :speakers="{ note: canNoteSpeakers, open: speakerNotesOpen }"
      :own-notes="panelOwnNotes"
      :results="{
        record: canRecordResults,
        amendments: amendmentsData?.amendments ?? [],
        finalVoted: panelFinalVoted,
      }"
      @item-saved="onItemSaved"
      @amendment-saved="onAmendmentSaved"
      @treated="onPanelTreated"
      @vote-changed="onVoteChanged"
      @position-saved="onPositionSaved"
      @speakers-updated="onSpeakersUpdated"
      @result-changed="onResultChanged"
      @reopen="reopenPanel"
      @notes-changed="refreshOwnNotes"
    />

    <LiveViewDocumentWindow
      v-model:open="previewDocumentOpen"
      :document="previewDocumentId ? (previewDocument ?? null) : null"
      :requested-id="previewDocumentId"
      :loading="previewLoading"
      :failed="previewFailed"
      :scroll="null"
      :document-path="previewDocumentPath"
      :live="false"
      :description="t('controlSheet.preview.documentDescription')"
    />
    <LiveViewAmendmentWindow
      v-model:amendment-id="previewAmendmentId"
      :rows="previewRows"
      :note-rows="previewNoteRows"
      :document="previewAmendment ? (previewDocument ?? null) : null"
      :loading="previewLoading"
      :failed="previewFailed"
      :show-position="showPositions"
      :document-path="previewDocumentPath"
    />
  </div>
</template>
