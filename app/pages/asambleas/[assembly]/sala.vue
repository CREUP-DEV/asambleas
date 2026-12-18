<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import { viewsSeating } from "~~/shared/utils/permissionRules";
import { hasSeatingRoom } from "~~/shared/utils/seating/groups";
import { SEATING_PHOTO_RETENTION_DAYS } from "~~/shared/constants/domain";
import type { SeatingPlanHandle } from "~/composables/seating/useSeatingSelection";

/**
 * The room of the assembly («Sala», docs/seating-plan.md, section 7): the
 * layout of the tables and who sits where, for the CEA, the Mesa, the
 * Secretaría and the Presidencia (seating:view or seating:edit). Hidden for
 * an AGET, held online.
 *
 * - The header counts the people, says how the last read of the Intranet's
 *   attendees went («Sincronizar», and once on opening when it is over ten
 *   minutes old, for editors), switches between «Cuentas» and «Asistentes»
 *   and, for editors, between «Ver», «Colocar» and «Editar sala».
 * - A room not laid out yet opens on the template gallery for editors.
 * - The plan is one SVG (SeatingPlan) that takes the height the header
 *   leaves; the page never scrolls besides it on large screens. «Lista»
 *   («Más») shows the same room as text, for screen readers and phones.
 * - «¿Dónde está…?» dims everyone else and centres the match; tapping a seat
 *   opens its details next to it (a drawer on a phone).
 * - «Colocar»: the tray (beside the plan, a drawer on a phone) picks an
 *   account or a person; the seats it would take light up under the pointer
 *   or the focus, green when they fit and red when not, and a tap or Enter
 *   places it. A tap on someone seated picks them to move (the block in
 *   «Cuentas», the person in «Asistentes»); a block of the same size swaps,
 *   anything else asks («Intercambiar», «Desplazar»). Delete or «Quitar»
 *   unseats; the seat's menu does the rest. «Proponer reparto» shows a
 *   proposal as a ghost to apply or discard. Every change is one
 *   assignments batch with the occupants the page saw (useSeatingPlacing),
 *   and the live region says what happened.
 *
 * The controller is the composables of app/composables/seating/ (ARQ-13):
 * the page resolves the assembly, calls them in this order (their watchers
 * and hooks register in it, all after the plan's first read) and wires the
 * template. What they share is useSeatingSelection's state.
 */

const { t } = useI18n();

const assemblyLabel = useAssemblyLabel();
const api = useApi();
const { can, me } = useMe();
const { assembly } = useCurrentAssembly();
const words = useSeatingWords();

useHead({
  title: () =>
    [t("seating.title"), assemblyLabel(assembly.value)]
      .filter(Boolean)
      .join(" · "),
});

const hasRoom = computed(() =>
  assembly.value ? hasSeatingRoom(assembly.value.type) : true,
);
const allowed = computed(() => hasRoom.value && viewsSeating(can));

const seating = useSeatingPlan({ allowed });
await seating.ready;
const plan = seating.plan;
const canEdit = computed(() => plan.value?.can.edit ?? false);
const meId = computed(() => me.value?.id ?? null);

const editor = useSeatingLayoutEditor({ plan });
const placing = useSeatingPlacing({ plan, refresh: seating.refresh });

const selection = useSeatingSelection();
const {
  focusedSeatId,
  selectedSeatId,
  announcement,
  detailsOpen,
  menuOpen,
  pick,
  hoverSeatId,
  trayOpen,
  redoAll,
  confirm,
} = selection;

// View («Cuentas» | «Asistentes») and «Lista» in the query, and the mode
const {
  view,
  viewItems,
  listWanted,
  hideList,
  mode,
  modeTabsKey,
  modeItems,
  placingMode,
  listShown,
} = useSeatingView({ canEdit, editor, selection });

// The room: the draft while editing, the saved one otherwise
const {
  layout,
  walk,
  proposal,
  proposalChanges,
  seats,
  seatById,
  counts,
  legend,
  tray,
  warnings,
} = useSeatingRoom({ plan, assembly, editor, mode, placingMode, selection });

const planView = useTemplateRef<SeatingPlanHandle>("planView");

const text = useSeatingPickText({ plan, walk, view, words, selection });
const { pickText, peopleText, seatAriaLabel } = text;

// «¿Dónde está…?»
const {
  query,
  matchIndex,
  search,
  searching,
  stepMatch,
  clearSearch,
  showSeats,
  highlightedSeatIds,
} = useSeatingSearch({
  plan,
  seats,
  seatById,
  planView,
  listWanted,
  hideList,
  seatAriaLabel,
  selection,
});

// Seat details
const details = useSeatingDetails({ seatById, planView, selection });
const { usePopover, detailsAnchor, detailsSeat } = details;

// Colocar: what is being placed, and the question when it does not simply fit
const picking = useSeatingPick({
  plan,
  walk,
  seats,
  view,
  placingMode,
  listShown,
  planView,
  placing,
  words,
  text,
  selection,
});
const {
  startPick,
  cancelPick,
  preview,
  pickStatus,
  commit,
  land,
  confirmOpen,
  confirmCanSwap,
  confirmSeats,
} = picking;

// «Proponer reparto»
const proposalActions = useSeatingProposal({
  proposal,
  seatById,
  placing,
  selection,
});
const { openProposal, discardProposal, applyProposal, ghosts, GHOST_RADIUS } =
  proposalActions;

// The tray: people and groups
const trayActions = useSeatingTray({
  plan,
  tray,
  meId,
  placing,
  words,
  unseat: picking.unseat,
  selection,
});
const {
  personModalOpen,
  personEditing,
  personGroupId,
  orderedGroups,
  onAddPerson,
  onEditPerson,
  onPersonAdd,
  onPersonEdit,
  onAddPlaceholder,
  setNeedsSeat,
  onUnseatPeople,
  groupModalOpen,
  groupEditing,
  onEditGroup,
  onGroupSave,
  removal,
  removalOpen,
  onDeleteGroup,
  confirmRemoval,
} = trayActions;

// Editar sala, and the first room from the gallery
const layoutActions = useSeatingLayoutActions({
  plan,
  mode,
  editor,
  words,
  planView,
  refresh: seating.refresh,
  selection,
});
const {
  onRegenerate,
  onAddChair,
  onRemoveChair,
  onChairMove,
  onSave,
  occupiedPeople,
  occupiedOpen,
  onCreate,
} = layoutActions;

// Seats: activation, Delete, the menu, and «Asignar…» from «Lista»
const {
  onSeatActivate,
  onDelete,
  menuAnchor,
  menuSeat,
  seatMenuOn,
  onSeatMenu,
  menuTitle,
  menuItems,
  onMenuSelect,
  onCancel,
  onFloorTap,
  selectedSeatIds,
  assignSeatId,
  assignOpen,
  assignCurrent,
  onAssign,
} = useSeatingSeats({
  plan,
  walk,
  layout,
  seatById,
  view,
  mode,
  placingMode,
  canEdit,
  proposal,
  planView,
  placing,
  text,
  details,
  picking,
  search: { searching, clearSearch },
  proposalActions,
  tray: trayActions,
  layoutActions,
  selection,
});

// The Intranet
const {
  onSync,
  sourceOpen,
  sourceSaving,
  chooseSource,
  sourceId,
  sourceLabel,
} = useSeatingIntranet({ plan, seating, api, assemblyLabel });

// «Más» --------------------------------------------------------------------------------------------

interface MoreItem {
  label: string;
  icon: string;
  run: () => void;
}

const moreList = computed<MoreItem[]>(() => {
  const items: MoreItem[] = [];
  if (plan.value?.layout && mode.value !== "edit") {
    items.push(
      listWanted.value
        ? {
            label: t("seating.list.showPlan"),
            icon: "i-lucide-map",
            run: () => {
              listWanted.value = false;
            },
          }
        : {
            label: t("seating.list.show"),
            icon: "i-lucide-list",
            run: () => {
              listWanted.value = true;
            },
          },
    );
  }
  if (canEdit.value) {
    items.push({
      label: t("seating.source.readOther"),
      icon: "i-lucide-users",
      run: () => {
        sourceOpen.value = true;
      },
    });
    if (sourceId.value) {
      items.push({
        label: t("seating.source.readOwn"),
        icon: "i-lucide-undo-2",
        run: () => void chooseSource(null),
      });
    }
  }
  return items;
});
const moreItems = computed<DropdownMenuItem[]>(() =>
  moreList.value.map((item) => ({
    label: item.label,
    icon: item.icon,
    onSelect: () => item.run(),
  })),
);

// Loading ---------------------------------------------------------------------------------------------

const loading = computed(() => seating.pending.value && !plan.value);
const failed = computed(() => Boolean(seating.error.value) && !plan.value);
</script>

<template>
  <div v-if="assembly" class="flex flex-col gap-3 lg:min-h-0 lg:flex-1">
    <!-- On large screens this root fills the hub body, so the plan takes the
         height the header leaves and the page never scrolls besides it. On
         a phone the plan keeps a height of its own and the page scrolls. -->
    <CommonEmptyState
      v-if="!hasRoom"
      icon="i-lucide-monitor"
      :title="t('seating.onlineTitle')"
      :description="t('seating.onlineDescription')"
      variant="outline"
    />

    <CommonEmptyState
      v-else-if="!allowed"
      icon="i-lucide-shield-x"
      :title="t('seating.forbiddenTitle')"
      :description="t('seating.forbiddenDescription')"
      variant="outline"
    />

    <div v-else-if="loading" class="space-y-3" role="status">
      <span class="sr-only">{{ t("seating.loading") }}</span>
      <USkeleton aria-hidden="true" class="h-10 w-72 max-w-full" />
      <USkeleton aria-hidden="true" class="h-96 w-full" />
    </div>

    <UAlert
      v-else-if="failed || !plan"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      :title="t('seating.loadError')"
      :actions="[
        {
          label: t('seating.retry'),
          color: 'error',
          variant: 'outline',
          onClick: () => seating.refresh(),
        },
      ]"
      role="alert"
    />

    <template v-else>
      <!-- Header: the action sits beside the title only, so the counts and
           the sync line keep the full width and do not wrap beside it
           (E-113). On a phone a long single action drops below the title
           instead of squeezing it. -->
      <div class="space-y-1">
        <div
          class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 sm:flex-nowrap"
        >
          <h2 class="text-highlighted min-w-0 text-xl font-semibold">
            {{ t("seating.title") }}
          </h2>
          <UButton
            v-if="moreList.length === 1"
            color="neutral"
            variant="outline"
            :icon="moreList[0]!.icon"
            :label="moreList[0]!.label"
            class="shrink-0"
            @click="moreList[0]!.run()"
          />
          <UDropdownMenu
            v-else-if="moreList.length > 1"
            :items="moreItems"
            :content="{ align: 'end' }"
          >
            <UButton
              color="neutral"
              variant="outline"
              icon="i-lucide-ellipsis"
              :label="t('seating.more')"
              class="shrink-0"
            />
          </UDropdownMenu>
        </div>
        <p
          v-if="counts && counts.people + counts.notNeeded + counts.gone > 0"
          class="text-default text-sm tabular-nums"
        >
          {{ words.countsText(counts) }}
        </p>
        <SeatingSyncLine
          :sync="plan.sync"
          :syncing="seating.syncing.value"
          :can-edit="canEdit"
          :source-label="sourceLabel"
          @sync="onSync"
          @read-other="sourceOpen = true"
        />
        <!-- The retention deleted the photos: why the bubbles show initials -->
        <p v-if="plan.photosRemovedAt" class="text-muted text-sm">
          {{
            t("seating.photosRemoved", {
              date: formatDate(plan.photosRemovedAt),
              days: SEATING_PHOTO_RETENTION_DAYS,
            })
          }}
        </p>
      </div>

      <!-- First time: the gallery for editors, a calm note for readers -->
      <template v-if="!plan.layout">
        <SeatingTemplateGallery
          v-if="canEdit"
          :saving="editor.saving.value"
          @create="onCreate"
        />
        <CommonEmptyState
          v-else
          icon="i-lucide-armchair"
          :title="t('seating.notReadyTitle')"
          :description="t('seating.notReadyDescription')"
          variant="outline"
        />
      </template>

      <template v-else>
        <!-- View, mode and search -->
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
          <UTabs
            v-model="view"
            :items="viewItems"
            :content="false"
            size="sm"
            :aria-label="t('seating.view.label')"
          />
          <UTabs
            v-if="canEdit"
            :key="modeTabsKey"
            v-model="mode"
            :items="modeItems"
            :content="false"
            size="sm"
            variant="link"
            :aria-label="t('seating.mode.label')"
          />
          <div class="flex min-w-0 flex-1 items-center gap-1 sm:justify-end">
            <UInput
              v-model="query"
              icon="i-lucide-search"
              :placeholder="t('seating.search.placeholder')"
              :aria-label="t('seating.search.label')"
              class="w-full sm:w-64"
              @keydown.enter.prevent="stepMatch($event.shiftKey ? -1 : 1)"
              @keydown.esc="clearSearch"
            >
              <template v-if="searching" #trailing>
                <span class="text-muted text-xs tabular-nums">
                  {{
                    search.seatIds.length === 0
                      ? t("seating.search.none")
                      : matchIndex >= 0
                        ? t("seating.search.position", {
                            index: matchIndex + 1,
                            count: search.seatIds.length,
                          })
                        : t(
                            "seating.search.found",
                            { count: search.seatIds.length },
                            search.seatIds.length,
                          )
                  }}
                </span>
                <UButton
                  color="neutral"
                  variant="link"
                  size="xs"
                  icon="i-lucide-x"
                  :aria-label="t('seating.search.clear')"
                  @click="clearSearch"
                />
              </template>
            </UInput>
          </div>
        </div>

        <SeatingLegend :entries="legend" />

        <!-- Colocar on a phone: the tray opens in a drawer -->
        <div
          v-if="placingMode && !proposal"
          class="flex flex-wrap items-center gap-2 lg:hidden"
        >
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-users"
            :label="
              t(
                'seating.tray.open',
                { count: counts?.unseated ?? 0 },
                counts?.unseated ?? 0,
              )
            "
            @click="trayOpen = true"
          />
        </div>

        <!-- The tray, the plan (or «Lista») and the side panel of «Editar sala» -->
        <div class="flex flex-col gap-3 lg:min-h-0 lg:flex-1 lg:flex-row">
          <template v-if="placingMode && walk">
            <SeatingProposalPanel
              v-if="proposal"
              v-model:redo-all="redoAll"
              class="lg:w-80 lg:shrink-0"
              :proposal="proposal"
              :plan="plan"
              :changes="proposalChanges"
              :busy="placing.busy.value"
              @apply="applyProposal"
              @discard="discardProposal"
              @show="showSeats"
            />
            <div
              v-else
              class="hidden lg:flex lg:min-h-0 lg:w-80 lg:shrink-0 lg:flex-col"
            >
              <SeatingTray
                class="lg:flex-1"
                :groups="tray"
                :walk="walk"
                :view="view"
                :pick="pick"
                :busy="placing.busy.value"
                :me-id="meId"
                @pick="startPick"
                @add-person="onAddPerson"
                @add-placeholder="onAddPlaceholder"
                @edit-person="onEditPerson"
                @delete-person="removal = { kind: 'person', person: $event }"
                @needs-seat="setNeedsSeat"
                @edit-group="onEditGroup"
                @delete-group="onDeleteGroup"
                @unseat="onUnseatPeople"
                @show="showSeats"
                @propose="openProposal"
              >
                <template #top>
                  <SeatingWarnings
                    :warnings="warnings"
                    :plan="plan"
                    :walk="walk"
                    @show="showSeats"
                  />
                </template>
              </SeatingTray>
            </div>
          </template>

          <SeatingListView
            v-if="listShown && walk"
            :walk="walk"
            :seats="seats"
            :groups="tray"
            :can-assign="canEdit && placingMode && !proposal"
            :busy="placing.busy.value"
            :picking="pick ? pickText(pick) : null"
            @assign="assignSeatId = $event"
            @place="land"
            @cancel="cancelPick"
          />

          <div
            v-else
            class="border-default bg-muted/30 relative min-h-[24rem] flex-1 overflow-hidden rounded-lg border lg:min-h-80"
          >
            <ClientOnly>
              <SeatingPlan
                v-if="layout && walk"
                ref="planView"
                v-model:focused-seat-id="focusedSeatId"
                :layout="layout"
                :walk="walk"
                :seats="seats"
                :label="t('seating.plan.label')"
                :seat-label="seatAriaLabel"
                :view="view"
                :mode="mode"
                :highlighted-seat-ids="highlightedSeatIds"
                :selected-seat-ids="selectedSeatIds"
                :preview="preview"
                @seat-activate="onSeatActivate"
                @seat-hover="hoverSeatId = $event"
                v-on="seatMenuOn ? { seatMenu: onSeatMenu } : {}"
                @chair-move="onChairMove"
                @delete="onDelete"
                @cancel="onCancel"
                @floor-tap="onFloorTap"
                @view-change="
                  detailsOpen = false;
                  menuOpen = false;
                "
              >
                <!-- The proposal's new seats, as a ghost -->
                <g
                  v-if="ghosts.length"
                  class="pointer-events-none"
                  aria-hidden="true"
                >
                  <circle
                    v-for="ghost in ghosts"
                    :key="`ghost-${ghost.id}`"
                    class="proposal-ghost"
                    :cx="ghost.x"
                    :cy="ghost.y"
                    :r="GHOST_RADIUS"
                    :style="{ stroke: ghost.ring }"
                  />
                </g>

                <template #overlay>
                  <div
                    v-if="pick"
                    class="bg-default/95 border-default absolute inset-x-2 top-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-sm shadow-sm sm:inset-x-auto sm:start-2 sm:max-w-lg"
                  >
                    <UIcon
                      name="i-lucide-hand"
                      class="text-primary size-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span class="text-default min-w-0 flex-1 break-words">
                      <span class="text-highlighted font-medium">
                        {{
                          t("seating.place.picking", { who: pickText(pick) })
                        }}
                      </span>
                      · {{ pickStatus }} ·
                      <span class="text-muted">{{
                        t("seating.place.escHint")
                      }}</span>
                    </span>
                    <UButton
                      color="neutral"
                      variant="outline"
                      size="xs"
                      :label="t('common.cancel')"
                      @click="cancelPick"
                    />
                  </div>
                  <div
                    v-else-if="proposal"
                    class="bg-default/95 border-default text-default absolute inset-x-2 top-2 flex items-center gap-2 rounded-lg border px-3 py-2 text-sm shadow-sm sm:inset-x-auto sm:start-2 sm:max-w-md"
                  >
                    <UIcon
                      name="i-lucide-wand-sparkles"
                      class="text-primary size-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{{ t("seating.proposal.ghostNote") }}</span>
                  </div>
                </template>
              </SeatingPlan>
              <template #fallback>
                <USkeleton aria-hidden="true" class="absolute inset-0" />
              </template>
            </ClientOnly>
            <p
              v-if="seats.length === 0"
              class="text-muted pointer-events-none absolute inset-x-0 top-6 px-6 text-center text-sm"
            >
              {{
                mode === "edit"
                  ? t("seating.plan.emptyEdit")
                  : t("seating.plan.empty")
              }}
            </p>
          </div>

          <SeatingEditPanel
            v-if="mode === 'edit' && editor.draft.value && walk"
            class="lg:w-80 lg:shrink-0"
            :draft="editor.draft.value"
            :walk="walk"
            :selected-seat-id="selectedSeatId"
            :dirty="editor.dirty.value"
            :saving="editor.saving.value"
            :saved-elsewhere="editor.savedElsewhere.value"
            :conflict="editor.conflict.value"
            :can-regenerate="editor.canRegenerate.value"
            @regenerate="onRegenerate"
            @add-chair="onAddChair"
            @remove-chair="onRemoveChair"
            @toggle-seat="editor.toggleSeat"
            @save="onSave()"
            @discard="editor.discard()"
            @load-theirs="editor.loadTheirs()"
            @keep-mine="editor.keepMine()"
          />
        </div>
      </template>

      <p class="sr-only" aria-live="polite" role="status">
        {{ announcement }}
      </p>

      <!-- The tray on a phone -->
      <UDrawer
        v-if="placingMode && walk"
        v-model:open="trayOpen"
        :title="t('seating.tray.title')"
        class="lg:hidden"
      >
        <template #body>
          <SeatingTray
            :groups="tray"
            :walk="walk"
            :view="view"
            :pick="pick"
            :busy="placing.busy.value"
            :me-id="meId"
            @pick="startPick"
            @add-person="onAddPerson"
            @add-placeholder="onAddPlaceholder"
            @edit-person="onEditPerson"
            @delete-person="removal = { kind: 'person', person: $event }"
            @needs-seat="setNeedsSeat"
            @edit-group="onEditGroup"
            @delete-group="onDeleteGroup"
            @unseat="onUnseatPeople"
            @show="showSeats"
            @propose="openProposal"
          >
            <template #top>
              <SeatingWarnings
                :warnings="warnings"
                :plan="plan"
                :walk="walk"
                @show="showSeats"
              />
            </template>
          </SeatingTray>
        </template>
      </UDrawer>

      <!-- A seat's details: next to it, or a drawer on a phone -->
      <UPopover
        v-if="usePopover"
        v-model:open="detailsOpen"
        :reference="detailsAnchor ?? undefined"
        :content="{ side: 'top', sideOffset: 10, collisionPadding: 12 }"
      >
        <template #content>
          <div class="p-3">
            <SeatingSeatDetails
              v-if="detailsSeat && walk"
              :seat="detailsSeat"
              :walk="walk"
            />
          </div>
        </template>
      </UPopover>
      <UDrawer
        v-else
        v-model:open="detailsOpen"
        :title="t('seating.details.title')"
      >
        <template #body>
          <SeatingSeatDetails
            v-if="detailsSeat && walk"
            :seat="detailsSeat"
            :walk="walk"
          />
        </template>
      </UDrawer>

      <!-- A seat's menu in «Colocar»: next to it, or a drawer on a phone -->
      <UPopover
        v-if="usePopover"
        v-model:open="menuOpen"
        :reference="menuAnchor ?? undefined"
        :content="{
          side: 'right',
          align: 'start',
          sideOffset: 8,
          collisionPadding: 12,
        }"
      >
        <template #content>
          <SeatingSeatMenu
            v-if="menuSeat"
            :title="menuTitle"
            :items="menuItems"
            @select="onMenuSelect"
          />
        </template>
      </UPopover>
      <UDrawer v-else v-model:open="menuOpen" :title="t('seating.menu.title')">
        <template #body>
          <SeatingSeatMenu
            v-if="menuSeat"
            :title="menuTitle"
            :items="menuItems"
            @select="onMenuSelect"
          />
        </template>
      </UDrawer>

      <!-- A placing that does not simply fit -->
      <UModal
        v-model:open="confirmOpen"
        :title="
          confirm && confirm.target.displaced.length > 0
            ? t('seating.place.occupiedTitle')
            : t('seating.place.shortTitle')
        "
        :dismissible="!placing.busy.value"
      >
        <template #body>
          <div v-if="confirm" class="text-default space-y-3 text-sm">
            <p>
              {{
                t("seating.place.confirmWhat", {
                  who: pickText(confirm.pick),
                  seats: confirmSeats,
                })
              }}
            </p>
            <p v-if="!confirm.target.fits">
              {{
                t("seating.place.shortDescription", {
                  fit: confirm.target.seatIds.length,
                  count: confirm.pick.personIds.length,
                })
              }}
            </p>
            <template v-if="confirm.target.displaced.length > 0">
              <p>
                {{
                  t("seating.place.occupiedDescription", {
                    who: peopleText(confirm.target.displaced),
                  })
                }}
              </p>
              <dl class="space-y-2">
                <div v-if="confirmCanSwap">
                  <dt class="text-highlighted font-medium">
                    {{ t("seating.place.swap") }}
                  </dt>
                  <dd class="text-muted">{{ t("seating.place.swapHint") }}</dd>
                </div>
                <div>
                  <dt class="text-highlighted font-medium">
                    {{ t("seating.place.displace") }}
                  </dt>
                  <dd class="text-muted">
                    {{ t("seating.place.displaceHint") }}
                  </dd>
                </div>
              </dl>
            </template>
          </div>
        </template>
        <template #footer>
          <div v-if="confirm" class="flex w-full flex-wrap justify-end gap-2">
            <UButton
              color="neutral"
              variant="outline"
              :label="t('common.cancel')"
              :disabled="placing.busy.value"
              @click="confirm = null"
            />
            <template v-if="confirm.target.displaced.length > 0">
              <UButton
                color="neutral"
                variant="outline"
                icon="i-lucide-log-out"
                :label="t('seating.place.displace')"
                :loading="placing.busy.value"
                @click="commit(confirm.pick, confirm.target, 'displace')"
              />
              <UButton
                v-if="confirmCanSwap"
                icon="i-lucide-arrow-left-right"
                :label="t('seating.place.swap')"
                :loading="placing.busy.value"
                @click="commit(confirm.pick, confirm.target, 'swap')"
              />
            </template>
            <UButton
              v-else
              icon="i-lucide-armchair"
              :label="
                t(
                  'seating.place.placeFitting',
                  { count: confirm.target.seatIds.length },
                  confirm.target.seatIds.length,
                )
              "
              :loading="placing.busy.value"
              @click="commit(confirm.pick, confirm.target, 'displace')"
            />
          </div>
        </template>
      </UModal>

      <!-- A save that would take seats from people -->
      <UModal
        v-model:open="occupiedOpen"
        :title="t('seating.edit.occupiedTitle')"
        :description="
          t(
            'seating.edit.occupiedDescription',
            { count: occupiedPeople.length },
            occupiedPeople.length,
          )
        "
        :dismissible="!editor.saving.value"
      >
        <template #body>
          <ul class="text-default max-h-64 space-y-1 overflow-y-auto text-sm">
            <li v-for="entry in occupiedPeople" :key="entry.seatId">
              {{ entry.text }}
            </li>
          </ul>
        </template>
        <template #footer>
          <div class="flex w-full flex-wrap justify-end gap-2">
            <UButton
              color="neutral"
              variant="outline"
              :label="t('common.cancel')"
              :disabled="editor.saving.value"
              @click="occupiedOpen = false"
            />
            <UButton
              color="warning"
              icon="i-lucide-save"
              :label="t('seating.edit.occupiedConfirm')"
              :loading="editor.saving.value"
              @click="onSave(true)"
            />
          </div>
        </template>
      </UModal>

      <template v-if="canEdit && walk">
        <SeatingAssignModal
          v-model:open="assignOpen"
          :seat-title="assignSeatId ? words.seatName(walk, assignSeatId) : ''"
          :current-person-id="assignCurrent"
          :groups="tray"
          :walk="walk"
          @choose="onAssign"
        />
        <SeatingPersonModal
          v-model:open="personModalOpen"
          :person="personEditing"
          :groups="orderedGroups"
          :group-id="personGroupId"
          :me-id="meId"
          :saving="placing.busy.value"
          @add="onPersonAdd"
          @edit="onPersonEdit"
        />
        <SeatingGroupModal
          v-model:open="groupModalOpen"
          :group="groupEditing"
          :saving="placing.busy.value"
          @save="onGroupSave"
        />
      </template>

      <!-- Deleting a person or a group made by hand -->
      <UModal
        v-model:open="removalOpen"
        :title="
          removal?.kind === 'group'
            ? t('seating.groups.deleteTitle', {
                acronym: removal.group.acronym,
              })
            : removal?.kind === 'person'
              ? t('seating.people.deleteTitle', {
                  name: words.personLabel(removal.person),
                })
              : ''
        "
        :description="
          removal?.kind === 'group'
            ? t(
                'seating.groups.deleteDescription',
                { count: removal.people },
                removal.people,
              )
            : t('seating.people.deleteDescription')
        "
        :dismissible="!placing.busy.value"
      >
        <template #footer>
          <div class="flex w-full flex-wrap justify-end gap-2">
            <UButton
              color="neutral"
              variant="outline"
              :label="t('common.cancel')"
              :disabled="placing.busy.value"
              @click="removal = null"
            />
            <UButton
              color="error"
              icon="i-lucide-trash-2"
              :label="t('common.delete')"
              :loading="placing.busy.value"
              @click="confirmRemoval"
            />
          </div>
        </template>
      </UModal>

      <SeatingSourceModal
        v-if="canEdit"
        v-model:open="sourceOpen"
        :assembly-id="assembly.id"
        :source-assembly-id="plan.sourceAssemblyId"
        :saving="sourceSaving"
        @choose="chooseSource"
      />
    </template>
  </div>
</template>

<style scoped>
/* «Proponer reparto»: the seats the proposal fills, as a dashed ghost ring
   of the account's colour, so it reads without colour too. */
.proposal-ghost {
  fill: none;
  stroke-width: 2.5px;
  stroke-dasharray: 4 4;
  vector-effect: non-scaling-stroke;
}
</style>
