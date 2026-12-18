<script setup lang="ts">
import { MILESTONE_KEYS, type MilestoneKey } from "~~/shared/constants/domain";
import type { AssemblyDto, CalendarBody } from "~~/shared/types/api";
import {
  checkCalendar,
  defaultMilestones,
  wholeDaysBeforeStart,
  type Milestones,
} from "~~/shared/utils/calendar";
import { MILESTONE_NOTE_MAX_LENGTH } from "~~/shared/constants/assembly";

/**
 * Calendar editor: one date-time per milestone (Europe/Madrid), a note, the
 * default deadlines of the assembly type (its calendar rules, edited in
 * /admin/calendario) and live warnings from checkCalendar. Read-only for
 * non-managers, and for everyone but an Admin once the assembly is closed
 * (useAssemblyWritable). The agenda turns final on its own on the "Orden
 * del día definitivo" date set here (agendaFinalSince).
 */

const { t, locale } = useI18n();

const assemblyLabel = useAssemblyLabel();
const toast = useToast();
const api = useApi();
const current = useCurrentAssembly();
const { assembly, sectionPath } = current;
const writable = useAssemblyWritable();
const editable = computed(
  () => Boolean(assembly.value?.can.manage) && writable.value,
);

useHead({
  title: () =>
    [t("calendar.title"), assemblyLabel(assembly.value)]
      .filter(Boolean)
      .join(" · "),
});

interface MilestoneForm {
  at: string | null;
  note: string;
}

type CalendarForm = {
  milestones: Record<MilestoneKey, MilestoneForm>;
};

function formFrom(value: AssemblyDto | null): CalendarForm {
  const milestones = Object.fromEntries(
    MILESTONE_KEYS.map((key) => [key, { at: null, note: "" }]),
  ) as Record<MilestoneKey, MilestoneForm>;
  for (const milestone of value?.milestones ?? []) {
    milestones[milestone.key] = {
      at: new Date(milestone.at).toISOString(),
      note: milestone.note ?? "",
    };
  }
  return { milestones };
}

function sameInstant(a: string | null, b: string | null): boolean {
  if (!a || !b) return a === b;
  return new Date(a).getTime() === new Date(b).getTime();
}

const saved = ref<CalendarForm>(formFrom(assembly.value));
const form = reactive<CalendarForm>(formFrom(assembly.value));
const saving = ref(false);
const announcement = ref("");
const remoteChanged = ref(false);

const changedKeys = computed(() =>
  MILESTONE_KEYS.filter((key) => {
    const before = saved.value.milestones[key];
    const after = form.milestones[key];
    return (
      !sameInstant(before.at, after.at) ||
      (after.at !== null && before.note.trim() !== after.note.trim())
    );
  }),
);
const changeCount = computed(() => changedKeys.value.length);
const dirty = computed(() => changeCount.value > 0);

function resetForm(value: AssemblyDto | null) {
  const next = formFrom(value);
  saved.value = next;
  Object.assign(form, formFrom(value));
  remoteChanged.value = false;
}

// Changes from elsewhere: adopt them when the form is clean, warn otherwise.
watch(
  () => (assembly.value ? JSON.stringify(assembly.value.milestones) : ""),
  (next, previous) => {
    if (next === previous || saving.value) return;
    if (dirty.value) remoteChanged.value = true;
    else resetForm(assembly.value);
  },
);

// Warnings and defaults --------------------------------------------------

const formMap = computed<Milestones>(() => {
  const map: Milestones = {};
  for (const key of MILESTONE_KEYS) {
    const at = form.milestones[key].at;
    if (at) map[key] = new Date(at);
  }
  return map;
});

const warnings = computed(() =>
  assembly.value
    ? checkCalendar(
        assembly.value.calendarRules,
        new Date(assembly.value.startDate),
        formMap.value,
        assembly.value.calendarDocuments,
      )
    : [],
);
const warnedKeys = computed(
  () => new Set(warnings.value.flatMap((warning) => warning.keys)),
);

const defaults = computed<Milestones>(() =>
  assembly.value
    ? defaultMilestones(
        assembly.value.calendarRules,
        new Date(assembly.value.startDate),
      )
    : {},
);

/**
 * Milestones in date order: the saved date, else the default one, else last
 * (ties keep the usual order). Sorted by what is saved, so a row does not jump
 * while someone types; it moves after saving.
 */
const orderedKeys = computed<MilestoneKey[]>(() => {
  const rank = (key: MilestoneKey) => {
    const at = saved.value.milestones[key].at;
    if (at) return new Date(at).getTime();
    return defaults.value[key]?.getTime() ?? Number.POSITIVE_INFINITY;
  };
  // Two undated keys give Infinity - Infinity = NaN, which falls through.
  return [...MILESTONE_KEYS].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      MILESTONE_KEYS.indexOf(a) - MILESTONE_KEYS.indexOf(b),
  );
});

const defaultsConfirmOpen = ref(false);

/** Whether applying the defaults would overwrite a date already set. */
const defaultsOverwrite = computed(() =>
  MILESTONE_KEYS.some((key) => {
    const proposed = defaults.value[key];
    const currentAt = form.milestones[key].at;
    return (
      proposed && currentAt && !sameInstant(currentAt, proposed.toISOString())
    );
  }),
);

function requestDefaults() {
  if (defaultsOverwrite.value) defaultsConfirmOpen.value = true;
  else applyDefaults();
}

function applyDefaults() {
  let applied = 0;
  for (const key of MILESTONE_KEYS) {
    const proposed = defaults.value[key];
    if (!proposed) continue;
    form.milestones[key].at = proposed.toISOString();
    applied += 1;
  }
  defaultsConfirmOpen.value = false;
  announcement.value = t(
    "calendar.defaultsApplied",
    { count: applied },
    applied,
  );
}

function clearMilestone(key: MilestoneKey) {
  form.milestones[key].at = null;
  form.milestones[key].note = "";
}

/** Offset from the assembly start, e.g. "12 días antes del inicio". */
function offsetLabel(key: MilestoneKey): string {
  const at = form.milestones[key].at;
  if (!at || !assembly.value) return "";
  const start = new Date(assembly.value.startDate);
  const date = new Date(at);
  const hours = Math.round((start.getTime() - date.getTime()) / 3_600_000);
  if (hours < 0) return t("calendar.afterStart");
  // Same time of day as the start: whole days, even across a clock change.
  const wholeDays = wholeDaysBeforeStart(start, date);
  if (wholeDays !== null) {
    return t("calendar.daysBeforeStart", { count: wholeDays }, wholeDays);
  }
  if (hours < 72 && hours % 24 !== 0) {
    return t("calendar.hoursBeforeStart", { count: hours }, hours);
  }
  const days = Math.round(hours / 24);
  return t("calendar.daysBeforeStart", { count: days }, days);
}

function defaultHint(key: MilestoneKey): string {
  const proposed = defaults.value[key];
  return proposed
    ? t("calendar.defaultHint", {
        date: formatDateTime(proposed, { locale: locale.value }),
      })
    : t("calendar.noDefault");
}

// Saving --------------------------------------------------------------------

const saveBar = useTemplateRef<HTMLElement>("saveBar");
const heading = useTemplateRef<HTMLElement>("heading");

/**
 * The bar goes once nothing is left to save: a focus inside it would be
 * lost, so it moves to the page's heading.
 */
function keepFocusOffBar(): void {
  if (!import.meta.client) return;
  if (saveBar.value?.contains(document.activeElement)) heading.value?.focus();
}

async function save() {
  const value = assembly.value;
  if (!value || !dirty.value) return;
  const body: CalendarBody = {
    milestones: changedKeys.value.map((key) => {
      const milestone = form.milestones[key];
      return {
        key,
        at: milestone.at,
        note: milestone.at ? milestone.note.trim() || null : null,
      };
    }),
  };
  saving.value = true;
  try {
    const updated = await api.send<AssemblyDto>(
      `${current.apiBase.value}/calendar`,
      {
        method: "PUT",
        body,
      },
    );
    current.setAssembly(updated);
    keepFocusOffBar();
    resetForm(updated);
    // The toast says it: the live region carries only what none says.
    announcement.value = "";
    toast.add({
      title: t("calendar.saved"),
      color: "success",
      icon: "i-lucide-check",
    });
  } catch (error) {
    api.notifyError(error, "calendar.saveError");
    if (api.isConflict(error)) await current.refresh();
  } finally {
    saving.value = false;
  }
}

function discard() {
  keepFocusOffBar();
  resetForm(assembly.value);
  announcement.value = t("calendar.discarded");
}

useLeaveGuard(
  () => dirty.value,
  () => t("calendar.unsavedConfirm"),
);

const fieldId = (key: MilestoneKey, field: "at" | "note" | "label") =>
  `milestone-${key}-${field}`;
</script>

<template>
  <div v-if="assembly" class="space-y-6">
    <!-- The content is capped as in /admin/calendario, so each date stays
         near its milestone on a wide screen; the save bar is not, since it
         spans the panel -->
    <div
      class="mx-auto flex w-full max-w-5xl flex-wrap items-start justify-between gap-3"
    >
      <div class="min-w-0 space-y-1">
        <h2
          ref="heading"
          tabindex="-1"
          class="text-highlighted text-xl font-semibold focus:outline-none"
        >
          {{ t("calendar.title") }}
        </h2>
        <p class="text-muted max-w-prose text-sm">
          {{ t("calendar.intro") }}
        </p>
      </div>
      <UButton
        v-if="editable"
        color="neutral"
        variant="outline"
        icon="i-lucide-wand-sparkles"
        :label="t('calendar.applyDefaults')"
        @click="requestDefaults"
      />
    </div>

    <!-- Read-only view -->
    <template v-if="!editable">
      <UCard class="mx-auto w-full max-w-5xl">
        <CalendarMilestoneTimeline
          :milestones="assembly.milestones"
          :start-date="assembly.startDate"
        />
      </UCard>
    </template>

    <form v-else class="space-y-6" novalidate @submit.prevent="save">
      <div class="mx-auto w-full max-w-5xl space-y-6">
        <UAlert
          v-if="remoteChanged"
          color="info"
          variant="subtle"
          icon="i-lucide-refresh-ccw"
          :title="t('calendar.remoteChanged')"
          :description="t('calendar.remoteChangedDescription')"
          :actions="[
            {
              label: t('calendar.loadRemote'),
              color: 'info',
              variant: 'outline',
              onClick: discard,
            },
          ]"
          role="status"
        />

        <CalendarWarningList :warnings="warnings" />
        <p
          v-if="warnings.length === 0"
          class="text-success flex items-center gap-1.5 text-sm"
        >
          <UIcon
            name="i-lucide-circle-check"
            class="size-4"
            aria-hidden="true"
          />
          {{ t("calendar.noWarnings") }}
        </p>

        <UCard :ui="{ body: 'p-0 sm:p-0' }">
          <template #header>
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="text-highlighted font-semibold">
                {{ t("calendar.milestonesTitle") }}
              </h3>
              <span class="text-muted flex items-center gap-1.5 text-xs">
                <UIcon
                  name="i-lucide-globe"
                  class="size-4"
                  aria-hidden="true"
                />
                {{ t("calendar.timeZoneHint") }}
              </span>
            </div>
          </template>

          <ul class="divide-default divide-y">
            <li
              v-for="key in orderedKeys"
              :key="key"
              class="grid gap-3 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]"
              :class="{ 'bg-warning/5': warnedKeys.has(key) }"
            >
              <div class="min-w-0 space-y-1">
                <div class="flex flex-wrap items-center gap-2">
                  <label
                    :id="fieldId(key, 'label')"
                    :for="fieldId(key, 'at')"
                    class="text-highlighted font-medium"
                  >
                    {{ t(`calendar.milestones.${key}`) }}
                  </label>
                  <UBadge
                    v-if="warnedKeys.has(key)"
                    color="warning"
                    variant="soft"
                    size="md"
                    icon="i-lucide-triangle-alert"
                    :label="t('calendar.hasWarning')"
                  />
                  <UBadge
                    v-if="changedKeys.includes(key)"
                    color="info"
                    variant="soft"
                    size="md"
                    :label="t('calendar.changed')"
                  />
                </div>
                <p class="text-muted text-sm">
                  {{ t(`calendar.explanations.${key}`) }}
                </p>
                <p class="text-dimmed text-xs">{{ defaultHint(key) }}</p>
              </div>

              <div class="space-y-2">
                <div class="flex items-center gap-2">
                  <CalendarDateTimeInput
                    :id="fieldId(key, 'at')"
                    v-model="form.milestones[key].at"
                    :aria-labelledby="fieldId(key, 'label')"
                    :invalid="warnedKeys.has(key)"
                    :disabled="saving"
                    class="min-w-0 flex-1"
                  />
                  <UTooltip :text="t('calendar.clear')">
                    <UButton
                      color="neutral"
                      variant="ghost"
                      icon="i-lucide-eraser"
                      :aria-label="
                        t('calendar.clearMilestone', {
                          milestone: t(`calendar.milestones.${key}`),
                        })
                      "
                      :disabled="saving || !form.milestones[key].at"
                      @click="clearMilestone(key)"
                    />
                  </UTooltip>
                </div>
                <p
                  v-if="form.milestones[key].at"
                  class="text-muted text-xs tabular-nums"
                >
                  {{ offsetLabel(key) }}
                </p>
                <!-- Grows with the note, so a long one reads whole -->
                <UTextarea
                  v-if="form.milestones[key].at"
                  :id="fieldId(key, 'note')"
                  v-model="form.milestones[key].note"
                  :placeholder="t('calendar.notePlaceholder')"
                  :aria-label="
                    t('calendar.noteLabel', {
                      milestone: t(`calendar.milestones.${key}`),
                    })
                  "
                  :maxlength="MILESTONE_NOTE_MAX_LENGTH"
                  :disabled="saving"
                  :rows="1"
                  autoresize
                  class="w-full"
                />
              </div>
            </li>
          </ul>
        </UCard>
      </div>

      <!--
        Only while there is something to save. It sticks to the panel's
        bottom edge, across the body's padding (-bottom/-mx/-mb of the
        hub's p-4 sm:p-6), so no strip of the page shows under it.
      -->
      <Transition
        enter-active-class="motion-safe:transition motion-safe:duration-150"
        enter-from-class="motion-safe:translate-y-2 opacity-0"
        leave-active-class="motion-safe:transition motion-safe:duration-150"
        leave-to-class="motion-safe:translate-y-2 opacity-0"
      >
        <div
          v-if="dirty || saving"
          ref="saveBar"
          class="bg-default/95 border-default sticky bottom-[calc(-1rem-var(--shell-session-pill-room,0px))] z-10 -mx-4 mb-[calc(-1rem-var(--shell-session-pill-room,0px))] flex flex-wrap items-center justify-end gap-2 border-t px-4 pt-3 pb-[calc(0.75rem+var(--shell-session-pill-room,0px))] backdrop-blur sm:bottom-[calc(-1.5rem-var(--shell-session-pill-room,0px))] sm:-mx-6 sm:mb-[calc(-1.5rem-var(--shell-session-pill-room,0px))] sm:px-6"
        >
          <span class="text-muted me-auto text-sm">
            {{ t("calendar.unsaved", { count: changeCount }, changeCount) }}
          </span>
          <UButton
            color="neutral"
            variant="ghost"
            :label="t('common.discard')"
            :disabled="saving"
            @click="discard"
          />
          <UButton
            type="submit"
            icon="i-lucide-save"
            :label="t('common.save')"
            :loading="saving"
          />
        </div>
      </Transition>
    </form>

    <p class="sr-only" aria-live="polite" role="status">{{ announcement }}</p>

    <UModal
      v-model:open="defaultsConfirmOpen"
      :title="t('calendar.defaultsConfirmTitle')"
      :description="t('calendar.defaultsConfirmDescription')"
    >
      <template #footer>
        <div class="flex w-full flex-wrap justify-end gap-2">
          <UButton
            color="neutral"
            variant="outline"
            :label="t('common.cancel')"
            @click="defaultsConfirmOpen = false"
          />
          <UButton
            :label="t('calendar.applyDefaults')"
            icon="i-lucide-wand-sparkles"
            @click="applyDefaults"
          />
        </div>
      </template>
    </UModal>

    <p class="text-muted mx-auto w-full max-w-5xl text-sm">
      <ULink
        :to="sectionPath('convocatoria')"
        class="inline-flex items-center gap-1"
      >
        <UIcon name="i-lucide-scroll-text" class="size-4" aria-hidden="true" />
        {{ t("calendar.seeConvocation") }}
      </ULink>
    </p>
  </div>
</template>
