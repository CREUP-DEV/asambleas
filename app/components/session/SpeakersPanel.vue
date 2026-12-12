<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import { createReusableTemplate } from "@vueuse/core";
import type { MemberDto, SpeakingTurnDto } from "~~/shared/types/api";
import { SPEAKER_NAME_MAX_LENGTH } from "~~/shared/constants/speakers";
import {
  DEFAULT_SPEAKING_LIMIT_SECONDS,
  SPEAKING_LIMIT_MAX_SECONDS,
  SPEAKING_LIMIT_MIN_SECONDS,
} from "~~/shared/constants/assembly";
import {
  sessionFormatDuration,
  sessionTurnDuration,
  sessionTurnWho,
} from "~/composables/session/sessionModel";
import { sessionRemovedTurns } from "~/composables/session/removedTurns";
import {
  SPEAKERS_VISIBLE_BUSY_KEY,
  useSessionConsoleContext,
} from "~/composables/session/useSessionConsole";

/**
 * Speaking turns: the Mesa writes down who asks for the floor (a member,
 * picked from a grid of every member who may ask, SessionSpeakerAddDialog,
 * and optionally the person), gives the floor (with a time limit when
 * the Mesa marks the turn as limited: the assembly's default, changed per
 * turn; its clock counts down and then the time over),
 * ends it and keeps the queue in order. Every Mesa device sees the same
 * list, live. Who has the floor and the one next step lead; the settings
 * (the default limit, and whether the attendees see who has the floor and
 * who is next, in the live view and on the projection) wait behind one
 * button by the waiting list's heading, or alone while the turns load or
 * fail to load, since neither depends on them (E-078).
 *
 * The waiting list stays clean: each row has one "Más" menu, and reordering
 * happens in an explicit mode with up and down buttons that keep the
 * keyboard focus on the turn being moved. Mistakes are mended from "Más":
 * the floor given to the wrong person goes back to the head of the list,
 * and a misspelt name is corrected. «Quitar de la lista» acts at once; the
 * turns taken off this item wait, folded, under «Quitados», each with
 * «Devolver a la lista», so a mistake is mended after its toast is gone
 * (WCAG 2.2.1). Until the session is open nobody is
 * written down nor given the floor; while it is suspended the Mesa may
 * still end the floor and take turns off the list.
 */
const session = useSessionConsoleContext();
const speakers = session.speakers;
const { t } = useI18n();
const toast = useToast();

const view = computed(() => speakers.view.value);
const speaking = computed(() => view.value.speaking);
const waiting = computed(() => view.value.waiting);
const done = computed(() => view.value.done);
const firstWaiting = computed(() => waiting.value[0] ?? null);

function who(turn: SpeakingTurnDto): string {
  return sessionTurnWho(turn) ?? t("session.speakers.unnamed");
}

function busyFor(turn: SpeakingTurnDto): boolean {
  return Boolean(session.busy.value[`speaker-${turn.id}`]);
}
/** A turn is changing: the floor buttons wait (adding one does not block). */
const anyTurnBusy = computed(() =>
  Object.keys(session.busy.value).some(
    (key) => key.startsWith("speaker-") && key !== "speaker-add",
  ),
);

// Who sees the turns ---------------------------------------------------------

const visible = computed(
  () => session.liveState.value?.speakersVisible ?? false,
);
// Its own busy key: the debate buttons do not wait for it.
const visibleBusy = computed(() =>
  Boolean(session.busy.value[SPEAKERS_VISIBLE_BUSY_KEY]),
);

function setVisible(value: boolean): void {
  if (visibleBusy.value || value === visible.value) return;
  void session.setSpeakersVisible(value);
}

/** The settings popover, by the waiting list or alone without the turns. */
const [DefineSettings, ReuseSettings] = createReusableTemplate();

// Time limits ------------------------------------------------------------------

/**
 * The default limit, in seconds: the time a turn gets when the Mesa marks
 * it as limited (not every turn is). Changed here, for the whole assembly.
 */
const defaultLimit = computed(
  () =>
    session.liveState.value?.speakingLimitSeconds ??
    DEFAULT_SPEAKING_LIMIT_SECONDS,
);
const limitBusy = computed(() => Boolean(session.busy.value["speaking-limit"]));
/** Seconds within what the server takes (10 seconds to an hour). */
const clampLimit = (seconds: number) =>
  Math.min(
    SPEAKING_LIMIT_MAX_SECONDS,
    Math.max(SPEAKING_LIMIT_MIN_SECONDS, Math.round(seconds)),
  );
const defaultSeconds = ref(defaultLimit.value);
watch(defaultLimit, (seconds) => {
  defaultSeconds.value = seconds;
});
function saveDefaultLimit(typed: number): void {
  if (!Number.isFinite(typed) || typed <= 0) {
    defaultSeconds.value = defaultLimit.value;
    return;
  }
  const seconds = clampLimit(typed);
  defaultSeconds.value = seconds;
  if (seconds !== defaultLimit.value) void session.setSpeakingLimit(seconds);
}

/** The limit of the turn with the floor, changed from its popover. */
const limitOpen = ref(false);
const turnSeconds = ref(DEFAULT_SPEAKING_LIMIT_SECONDS);
watch(limitOpen, (isOpen) => {
  if (!isOpen || !speaking.value) return;
  turnSeconds.value = speaking.value.limitSeconds ?? defaultLimit.value;
});
async function saveTurnLimit(seconds: number | null): Promise<void> {
  const turn = speaking.value;
  if (!turn) return;
  if (await speakers.setLimit(turn, seconds)) limitOpen.value = false;
}

/** "3:00" for a limit in seconds. */
const limitText = (seconds: number) => sessionFormatDuration(seconds);

// Adding a turn --------------------------------------------------------------

/** Nothing is written down or given before the session opens. */
const closed = computed(() => !session.inSession.value);

const { data: members, status: membersStatus } = useLazyReadFetch<MemberDto[]>(
  "/api/members",
  {
    key: "session-speaker-members",
    server: false,
    default: () => [],
  },
);

function openAdd(): void {
  if (!session.requireInSession()) return;
  session.speakerAddDialog.open = true;
}
// The panel moves between the wide and the narrow layout: the dialog the
// other copy would open goes with it.
onBeforeUnmount(() => {
  session.speakerAddDialog.open = false;
});

// The floor ------------------------------------------------------------------

/**
 * The one main action: give the floor to the first in line (which ends the
 * current turn), or end the current turn when nobody is waiting.
 */
const mainAction = computed(() => {
  const first = firstWaiting.value;
  if (first) {
    return {
      label: speaking.value
        ? t("session.speakers.nextTo", { who: who(first) })
        : t("session.speakers.giveTo", { who: who(first) }),
      icon: "i-lucide-mic",
      busy:
        busyFor(first) || (speaking.value ? busyFor(speaking.value) : false),
      // Giving the floor waits for the session to open.
      blocked: closed.value,
    };
  }
  if (speaking.value) {
    return {
      label: t("session.speakers.finish"),
      icon: "i-lucide-mic-off",
      busy: busyFor(speaking.value),
      blocked: false,
    };
  }
  return null;
});

const renameItem = (turn: SpeakingTurnDto): DropdownMenuItem => ({
  label: t("session.speakers.rename"),
  icon: "i-lucide-pencil",
  disabled: closed.value,
  onSelect: () => session.openSpeakerRename(turn),
});

/**
 * Gives the floor out of turn. It ends the turn of whoever was speaking, so
 * the Mesa is told: the menu item does not say it, unlike "Siguiente".
 */
async function giveFloorNow(turn: SpeakingTurnDto): Promise<void> {
  const current = speaking.value;
  const ok = await speakers.giveFloor(turn);
  if (ok && current && current.id !== turn.id) {
    toast.add({
      id: `session-speaker-ended-${current.id}`,
      title: t("session.speakers.interrupted", { who: who(current) }),
      color: "neutral",
      icon: "i-lucide-mic-off",
    });
  }
}

/** Gives a waiting turn the default limit, or takes its limit away. */
const limitItem = (turn: SpeakingTurnDto): DropdownMenuItem =>
  turn.limitSeconds
    ? {
        label: t("session.speakers.limitRemove"),
        icon: "i-lucide-timer-off",
        disabled: closed.value,
        onSelect: () => void speakers.setLimit(turn, null),
      }
    : {
        label: t("session.speakers.limitAdd", {
          time: limitText(defaultLimit.value),
        }),
        icon: "i-lucide-hourglass",
        disabled: closed.value,
        onSelect: () => void speakers.setLimit(turn, defaultLimit.value),
      };

function turnMenu(turn: SpeakingTurnDto): DropdownMenuItem[][] {
  return [
    [
      {
        label: t("session.speakers.giveNow"),
        icon: "i-lucide-mic",
        disabled: closed.value,
        onSelect: () => void giveFloorNow(turn),
      },
      // To the head in one PUT, instead of one arrow click per place (SAL-2).
      ...(firstWaiting.value && firstWaiting.value.id !== turn.id
        ? [
            {
              label: t("session.speakers.moveToTop"),
              icon: "i-lucide-arrow-up-to-line",
              onSelect: () => void speakers.moveToTop(turn),
            },
          ]
        : []),
      renameItem(turn),
      limitItem(turn),
    ],
    [
      {
        label: t("session.speakers.remove"),
        icon: "i-lucide-x",
        color: "error",
        onSelect: () => void speakers.remove(turn),
      },
    ],
  ];
}

/** The floor given by mistake goes back; a name is corrected. */
function speakingMenu(turn: SpeakingTurnDto): DropdownMenuItem[][] {
  return [
    [
      {
        label: t("session.speakers.backToQueue"),
        icon: "i-lucide-undo-2",
        disabled: closed.value,
        onSelect: () => void speakers.returnToQueue(turn),
      },
      renameItem(turn),
    ],
  ];
}

// Correcting a name ------------------------------------------------------------

// The dialog's state lives in the console, so the shortcuts pause while it
// is open.
const renameDialog = session.speakerRenameDialog;
const renameOpen = computed({
  get: () => renameDialog.open,
  set: (value: boolean) => {
    renameDialog.open = value;
  },
});
const renameTarget = computed(() => renameDialog.turn);
// Opened from a turn's «⋯»: the focus goes back to it on close (ACC-4).
const { content: renameContent } = useMenuDialogFocus({ open: renameOpen });
const renameValue = ref("");
watch(
  () => renameDialog.open,
  (isOpen) => {
    if (isOpen) renameValue.value = renameDialog.turn?.speaker ?? "";
  },
);
const renaming = computed(() =>
  renameTarget.value ? busyFor(renameTarget.value) : false,
);
/**
 * Something to save: a different name, and never no name at all for a
 * turn without a member (the server needs one of the two).
 */
const canRename = computed(() => {
  const target = renameTarget.value;
  if (!target || renaming.value) return false;
  const value = renameValue.value.trim();
  if (value === (target.speaker ?? "")) return false;
  return value !== "" || target.member !== null;
});

async function saveRename(): Promise<void> {
  const target = renameTarget.value;
  if (!target || !canRename.value) return;
  if (await speakers.rename(target, renameValue.value)) {
    renameOpen.value = false;
  }
}

// Reordering -----------------------------------------------------------------

const reordering = ref(false);
watch(
  () => waiting.value.length,
  (count) => {
    if (count < 2) reordering.value = false;
  },
);

function buttonId(turn: SpeakingTurnDto, direction: "up" | "down"): string {
  return `session-speaker-${turn.id}-${direction}`;
}

/**
 * Moves a turn one place and keeps the focus on it, so pressing the same
 * key again keeps moving it. At either end the focus goes to the button
 * that still works.
 */
async function move(turn: SpeakingTurnDto, step: 1 | -1): Promise<void> {
  // No early return while its PUT goes: the clicks add up to one target
  // (useSessionSpeakers.move, SAL-2).
  await speakers.move(turn, step);
  await nextTick();
  const index = waiting.value.findIndex((other) => other.id === turn.id);
  if (index === -1) return;
  const atEnd = step === -1 ? index === 0 : index === waiting.value.length - 1;
  const direction = (step === -1) !== atEnd ? "up" : "down";
  window.document.getElementById(buttonId(turn, direction))?.focus();
}

// Who already spoke ------------------------------------------------------------

const doneOpen = ref(false);

// Who was taken off the list -----------------------------------------------------

/** Turns taken off this item's list, the last first: back from here. */
const removed = computed(() =>
  sessionRemovedTurns(
    speakers.turns.value,
    session.liveState.value?.agendaItemId ?? null,
  ),
);
const removedOpen = ref(false);

const restoreButtonId = (turn: SpeakingTurnDto) =>
  `session-speaker-${turn.id}-restore`;
const moreButtonId = (turn: SpeakingTurnDto) =>
  `session-speaker-${turn.id}-more`;

/**
 * Brings a turn back to the list. Its row leaves the fold, so the focus
 * goes to the next turn still there, or, with none left, to the turn's
 * «Más» in the waiting list: never to the top of the page.
 */
async function bringBack(turn: SpeakingTurnDto): Promise<void> {
  const index = removed.value.findIndex((other) => other.id === turn.id);
  if (!(await speakers.bringBack(turn))) return;
  await nextTick();
  const next = removed.value[Math.min(index, removed.value.length - 1)];
  const target = next
    ? restoreButtonId(next)
    : waiting.value.some((other) => other.id === turn.id)
      ? moreButtonId(turn)
      : null;
  if (target) window.document.getElementById(target)?.focus();
}

// Screen readers ---------------------------------------------------------------

/**
 * One region that is always there says who has the floor, so a change
 * made from another Mesa device is announced too.
 */
const announcement = computed(() =>
  speaking.value
    ? t("session.speakers.summarySpeaking", { who: who(speaking.value) })
    : t("session.speakers.nobodySpeaking"),
);

function duration(turn: SpeakingTurnDto): string | null {
  const seconds = sessionTurnDuration(turn);
  return seconds === null ? null : sessionFormatDuration(seconds);
}
</script>

<template>
  <div class="space-y-4">
    <DefineSettings>
      <!-- Who sees the turns and the default limit: settings, behind one
           button, so the turns keep the column (E-078). Closing it saves a
           time typed and not committed: the fields go with the popover,
           before their own commit could run. -->
      <UPopover
        :content="{ align: 'end' }"
        @update:open="(open) => open || saveDefaultLimit(defaultSeconds)"
      >
        <UTooltip :text="t('session.speakers.settings')">
          <UButton
            size="sm"
            color="neutral"
            variant="ghost"
            icon="i-lucide-settings-2"
            :aria-label="t('session.speakers.settings')"
          />
        </UTooltip>
        <template #content>
          <div class="w-80 max-w-[calc(100vw-2rem)] space-y-3 p-3">
            <SessionDurationFields
              v-model="defaultSeconds"
              :legend="t('session.speakers.limitDefault')"
              :description="t('session.speakers.limitDefaultHint')"
              :disabled="limitBusy"
              @commit="saveDefaultLimit"
            />
            <USwitch
              :model-value="visible"
              :loading="visibleBusy"
              :disabled="visibleBusy || (closed && !visible)"
              :label="t('session.speakers.visible')"
              :description="
                visible
                  ? t('session.speakers.visibleOn')
                  : t('session.speakers.visibleOff')
              "
              @update:model-value="setVisible"
            />
          </div>
        </template>
      </UPopover>
    </DefineSettings>

    <p class="sr-only" aria-live="polite" aria-atomic="true">
      {{ speakers.loading.value ? "" : announcement }}
    </p>

    <div v-if="speakers.loading.value" class="space-y-2" role="status">
      <span class="sr-only">{{ t("common.loading") }}</span>
      <USkeleton aria-hidden="true" class="h-20 w-full" />
      <USkeleton aria-hidden="true" class="h-10 w-full" />
    </div>

    <UAlert
      v-else-if="speakers.unavailable.value"
      color="neutral"
      variant="subtle"
      icon="i-lucide-circle-alert"
      :title="t('session.speakers.loadError')"
      :actions="[
        {
          label: t('session.actions.retry'),
          color: 'neutral',
          variant: 'outline',
          onClick: () => {
            void speakers.refresh();
          },
        },
      ]"
    />
    <div
      v-if="speakers.loading.value || speakers.unavailable.value"
      class="flex justify-end"
    >
      <ReuseSettings />
    </div>

    <template v-else>
      <!-- Which part is behind, where the floor is given. Not a live
           region: the toolbar's connection badge already says it (SES-10). -->
      <p
        v-if="speakers.failed.value"
        class="text-muted flex items-center gap-1.5 text-xs"
      >
        <UIcon
          name="i-lucide-cloud-off"
          class="size-3.5 shrink-0"
          aria-hidden="true"
        />
        {{ t("session.speakers.stale") }}
      </p>

      <!-- Who has the floor, and the one next step. -->
      <section
        class="rounded-lg border p-3"
        :class="speaking ? 'border-primary/50 bg-primary/5' : 'border-default'"
        :aria-label="t('session.speakers.floor')"
      >
        <template v-if="speaking">
          <p class="text-toned text-xs">{{ t("session.speakers.speaking") }}</p>
          <div class="mt-1 flex items-center gap-3">
            <p class="text-highlighted min-w-0 flex-1 text-lg font-semibold">
              <LiveViewSpeakerName :turn="speaking" />
            </p>
            <SessionSpeakerTimer
              :started-at="speaking.startedAt"
              :limit-seconds="speaking.limitSeconds"
              class="text-highlighted text-2xl font-semibold"
            />
            <UDropdownMenu
              :items="speakingMenu(speaking)"
              :content="{ align: 'end' }"
            >
              <UButton
                size="sm"
                color="neutral"
                variant="ghost"
                icon="i-lucide-ellipsis"
                :aria-label="t('session.speakers.more', { who: who(speaking) })"
                :loading="busyFor(speaking)"
                :disabled="anyTurnBusy"
              />
            </UDropdownMenu>
          </div>
        </template>
        <p v-else class="text-default text-sm">
          {{
            firstWaiting
              ? t("session.speakers.nobodySpeaking")
              : t("session.speakers.empty")
          }}
        </p>

        <!-- The limit of the turn with the floor: on, off or another time. -->
        <UPopover v-if="speaking" v-model:open="limitOpen">
          <UButton
            class="mt-2"
            size="xs"
            color="neutral"
            :variant="speaking.limitSeconds ? 'soft' : 'outline'"
            :icon="
              speaking.limitSeconds ? 'i-lucide-hourglass' : 'i-lucide-timer'
            "
            :label="
              speaking.limitSeconds
                ? t('session.speakers.limitOf', {
                    time: limitText(speaking.limitSeconds),
                  })
                : t('session.speakers.limitNone')
            "
            :disabled="closed || busyFor(speaking)"
          />
          <template #content>
            <form
              class="w-72 max-w-[calc(100vw-2rem)] space-y-3 p-3"
              @submit.prevent="saveTurnLimit(clampLimit(turnSeconds))"
            >
              <SessionDurationFields
                v-model="turnSeconds"
                :legend="t('session.speakers.limitMinutes')"
              />
              <div class="flex flex-wrap justify-end gap-2">
                <UButton
                  v-if="speaking.limitSeconds"
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  :label="t('session.speakers.limitRemove')"
                  @click="saveTurnLimit(null)"
                />
                <UButton
                  type="submit"
                  size="sm"
                  :label="t('session.speakers.limitApply')"
                  :loading="busyFor(speaking)"
                />
              </div>
            </form>
          </template>
        </UPopover>

        <div v-if="mainAction" class="mt-3 flex flex-wrap gap-2">
          <UButton
            :icon="mainAction.icon"
            :label="mainAction.label"
            :loading="mainAction.busy"
            :disabled="anyTurnBusy || mainAction.blocked"
            @click="speakers.next()"
          />
          <UButton
            v-if="speaking && firstWaiting"
            color="neutral"
            variant="outline"
            icon="i-lucide-mic-off"
            :label="t('session.speakers.finish')"
            :disabled="anyTurnBusy"
            @click="speakers.finish(speaking)"
          />
        </div>
      </section>

      <!-- Write a turn down: a grid of members, optional person. -->
      <UButton
        block
        color="neutral"
        variant="soft"
        icon="i-lucide-plus"
        :label="t('session.speakers.addOpen')"
        :disabled="closed"
        @click="openAdd"
      />
      <SessionSpeakerAddDialog
        :members="members ?? []"
        :loading="membersStatus === 'pending'"
      />

      <!-- Waiting turns. -->
      <section class="space-y-2" aria-labelledby="session-speakers-waiting">
        <div class="flex items-center gap-2">
          <h3
            id="session-speakers-waiting"
            class="text-highlighted me-auto text-sm font-semibold"
          >
            {{
              t(
                "session.speakers.waiting",
                { count: waiting.length },
                waiting.length,
              )
            }}
          </h3>
          <UButton
            v-if="waiting.length >= 2"
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="reordering ? 'i-lucide-check' : 'i-lucide-arrow-up-down'"
            :label="
              reordering
                ? t('session.speakers.reorderDone')
                : t('session.speakers.reorder')
            "
            :aria-pressed="reordering"
            @click="reordering = !reordering"
          />
          <ReuseSettings />
        </div>
        <p v-if="waiting.length === 0" class="text-muted text-sm">
          {{ t("session.speakers.waitingEmpty") }}
        </p>
        <ol
          v-else
          class="border-default divide-default divide-y rounded-lg border"
        >
          <li
            v-for="(turn, index) in waiting"
            :key="turn.id"
            class="flex min-h-11 items-center gap-2 px-2 py-1"
          >
            <span
              class="text-muted w-5 shrink-0 text-end text-sm tabular-nums"
              aria-hidden="true"
            >
              {{ index + 1 }}
            </span>
            <span class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              <LiveViewSpeakerName :turn="turn" class="text-default text-sm" />
              <UBadge
                v-if="turn.priority"
                color="warning"
                variant="subtle"
                size="md"
                icon="i-lucide-zap"
                :label="t('session.speakers.priority')"
              />
              <UIcon
                v-if="turn.limitSeconds"
                name="i-lucide-hourglass"
                class="text-muted size-3.5 shrink-0"
                :aria-label="
                  t('session.speakers.limitOf', {
                    time: limitText(turn.limitSeconds),
                  })
                "
              />
            </span>
            <template v-if="reordering">
              <UButton
                :id="buttonId(turn, 'up')"
                size="sm"
                color="neutral"
                variant="ghost"
                icon="i-lucide-arrow-up"
                :aria-label="t('session.speakers.moveUp', { who: who(turn) })"
                :disabled="index === 0"
                @click="move(turn, -1)"
              />
              <UButton
                :id="buttonId(turn, 'down')"
                size="sm"
                color="neutral"
                variant="ghost"
                icon="i-lucide-arrow-down"
                :aria-label="t('session.speakers.moveDown', { who: who(turn) })"
                :disabled="index === waiting.length - 1"
                @click="move(turn, 1)"
              />
            </template>
            <UDropdownMenu
              v-else
              :items="turnMenu(turn)"
              :content="{ align: 'end' }"
            >
              <UButton
                :id="moreButtonId(turn)"
                size="sm"
                color="neutral"
                variant="ghost"
                icon="i-lucide-ellipsis"
                :aria-label="t('session.speakers.more', { who: who(turn) })"
                :loading="busyFor(turn)"
              />
            </UDropdownMenu>
          </li>
        </ol>
      </section>

      <!-- Who already spoke on this item, folded away. -->
      <section v-if="done.length > 0">
        <UButton
          color="neutral"
          variant="link"
          size="sm"
          class="px-0"
          :trailing-icon="
            doneOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'
          "
          :label="
            t('session.speakers.done', { count: done.length }, done.length)
          "
          :aria-expanded="doneOpen"
          aria-controls="session-speakers-done"
          @click="doneOpen = !doneOpen"
        />
        <ul
          v-show="doneOpen"
          id="session-speakers-done"
          class="text-muted mt-1 space-y-1 text-sm"
        >
          <li
            v-for="turn in done"
            :key="turn.id"
            class="flex items-center gap-2"
          >
            <span class="min-w-0 flex-1 truncate">{{ who(turn) }}</span>
            <span v-if="duration(turn)" class="tabular-nums">
              {{ duration(turn) }}
            </span>
          </li>
        </ul>
      </section>

      <!-- Who was taken off the list, folded away, to bring back a mistake. -->
      <section v-if="removed.length > 0">
        <UButton
          color="neutral"
          variant="link"
          size="sm"
          class="px-0"
          :trailing-icon="
            removedOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'
          "
          :label="
            t(
              'session.speakers.removedList',
              { count: removed.length },
              removed.length,
            )
          "
          :aria-expanded="removedOpen"
          aria-controls="session-speakers-removed"
          @click="removedOpen = !removedOpen"
        />
        <ul
          v-show="removedOpen"
          id="session-speakers-removed"
          class="text-muted mt-1 space-y-1 text-sm"
        >
          <li
            v-for="turn in removed"
            :key="turn.id"
            class="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1"
          >
            <span class="min-w-0 flex-1 break-words">{{ who(turn) }}</span>
            <UButton
              :id="restoreButtonId(turn)"
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-lucide-undo-2"
              :label="t('session.speakers.backToQueue')"
              :aria-label="
                t('session.speakers.backToQueueOf', { who: who(turn) })
              "
              :loading="busyFor(turn)"
              :disabled="closed || busyFor(turn)"
              @click="bringBack(turn)"
            />
          </li>
        </ul>
      </section>
    </template>

    <UModal
      v-model:open="renameOpen"
      :title="t('session.speakers.renameTitle')"
      :content="renameContent"
      :description="
        renameTarget
          ? t('session.speakers.renameHint', { who: who(renameTarget) })
          : undefined
      "
    >
      <template #body>
        <form
          id="session-speaker-rename"
          class="space-y-3"
          @submit.prevent="saveRename"
        >
          <UFormField
            :label="t('session.speakers.person')"
            :hint="
              renameTarget?.member ? t('session.vote.optional') : undefined
            "
            name="session-speaker-rename"
          >
            <UInput
              v-model="renameValue"
              :maxlength="SPEAKER_NAME_MAX_LENGTH"
              autocomplete="off"
              autofocus
              class="w-full"
            />
          </UFormField>
        </form>
      </template>
      <template #footer="{ close }">
        <div class="flex w-full flex-wrap justify-end gap-2">
          <UButton
            color="neutral"
            variant="ghost"
            :label="t('common.cancel')"
            @click="close"
          />
          <UButton
            type="submit"
            form="session-speaker-rename"
            icon="i-lucide-check"
            :label="t('common.save')"
            :loading="renaming"
            :disabled="!canRename"
          />
        </div>
      </template>
    </UModal>
  </div>
</template>
