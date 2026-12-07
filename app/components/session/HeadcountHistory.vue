<script setup lang="ts">
import type {
  HeadcountDto,
  HeadcountHistoryDto,
  HeadcountVersionDto,
} from "~~/shared/types/api";
import type {
  HeadcountMemberState,
  HeadcountRevisionGuest,
} from "~~/shared/utils/headcount";
import { useApi } from "~/composables/api/useApi";
import {
  headcountCorrections,
  historyMembers,
  type HeadcountCorrection,
} from "./-headcountHistory";

/**
 * «Ver cambios» of a corrected headcount (the Mesa's panel): every
 * correction, newest first, with who made it and when (the Admin behind an
 * impersonation, for whoever may know it) and what it changed: who came or
 * left, delegations, guests, the note and the figures; then the count as it
 * was taken. A count corrected before the platform kept the versions says
 * so instead. Read when it opens (GET .../headcounts/[headcount]/history)
 * and again whenever the count changes while it is open: the panel's list
 * follows the live stream, so a new `updatedAt` means a new correction.
 */
const props = defineProps<{
  /** The assembly's API base, e.g. `/api/assemblies/{id}`. */
  apiBase: string;
  headcount: HeadcountDto | null;
}>();
const open = defineModel<boolean>("open", { required: true });

const { t, locale } = useI18n();
const api = useApi();
const now = useAppNow();

const history = ref<HeadcountHistoryDto | null>(null);
const failed = ref(false);
const loading = ref(false);
/** Answers to an older request are dropped. */
let request = 0;

async function load(): Promise<void> {
  const id = props.headcount?.id;
  if (!id) return;
  const mine = ++request;
  loading.value = true;
  failed.value = false;
  try {
    const answer = await api.get<HeadcountHistoryDto>(
      `${props.apiBase}/headcounts/${encodeURIComponent(id)}/history`,
    );
    if (mine === request) history.value = answer;
  } catch {
    if (mine === request) failed.value = true;
  } finally {
    if (mine === request) loading.value = false;
  }
}

watch(
  () => [open.value, props.headcount?.id, props.headcount?.updatedAt] as const,
  ([isOpen, id], previous) => {
    if (!isOpen || !id) return;
    if (previous && previous[1] !== id) history.value = null;
    void load();
  },
  { immediate: true },
);

function moment(value: string) {
  return formatMoment(value, { locale: locale.value, now: now.value });
}

const title = computed(() => {
  if (!props.headcount) return "";
  const { text, today } = moment(props.headcount.takenAt);
  return today
    ? t("session.headcount.history.title", { time: text })
    : t("session.headcount.history.titleDay", { moment: text });
});

const members = computed(() =>
  history.value ? historyMembers(history.value) : new Map(),
);
const corrections = computed(() =>
  history.value ? headcountCorrections(history.value) : [],
);
const original = computed<HeadcountVersionDto | null>(
  () => history.value?.versions[0] ?? null,
);
/** The version in force: how a count corrected untracked ended. */
const current = computed<HeadcountVersionDto | null>(
  () => history.value?.versions.at(-1) ?? null,
);

function acronym(memberId: string | null): string {
  if (!memberId) return "?";
  return members.value.get(memberId)?.acronym ?? "?";
}

function markText(state: HeadcountMemberState | null): string {
  if (!state) return t("session.headcount.history.absent");
  if (state.mark === "present") return t("session.headcount.history.present");
  return t("session.headcount.history.delegated", {
    member: acronym(state.delegateMemberId),
  });
}

function memberLine(change: HeadcountCorrection["members"][number]): string {
  return t("session.headcount.history.member", {
    member: acronym(change.memberId),
    from: markText(change.from),
    to: markText(change.to),
  });
}

function guestKey(guest: HeadcountRevisionGuest): string {
  return guest.userId ?? `name:${guest.name}`;
}

function figuresText(version: { present: number; delegated: number }): string {
  const eligible = history.value?.eligible ?? 0;
  return t(
    "session.headcount.figures",
    { present: version.present, eligible, delegated: version.delegated },
    version.delegated,
  );
}

function header(correction: HeadcountCorrection): string {
  const parts = [moment(correction.at).text];
  if (correction.byName) parts.push(correction.byName);
  if (correction.impersonatedBy) {
    parts.push(
      t("controlSheet.panel.impersonated", {
        admin: correction.impersonatedBy.name,
      }),
    );
  }
  return parts.join(" · ");
}

const originalLine = computed(() => {
  const version = original.value;
  if (!version) return "";
  const { text, today } = moment(version.from);
  const name = version.byName ?? "—";
  return today
    ? t("session.headcount.history.original", { time: text, name })
    : t("session.headcount.history.originalDay", { moment: text, name });
});
</script>

<template>
  <UModal v-model:open="open" :title="title">
    <template #body>
      <!-- Also above a history already shown: a refetch that failed leaves
           it out of date, and only this notice says so. -->
      <UAlert
        v-if="failed"
        :class="history ? 'mb-4' : undefined"
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        :title="t('session.headcount.history.loadError')"
        :actions="[
          {
            label: t('session.headcount.retry'),
            color: 'neutral',
            variant: 'outline',
            onClick: () => void load(),
          },
        ]"
      />
      <p v-if="!history && !failed" class="text-muted text-sm">
        {{ t("session.headcount.history.loading") }}
      </p>
      <div v-if="history" class="space-y-4 text-sm">
        <ol v-if="corrections.length > 0" class="space-y-3">
          <li v-for="correction in corrections" :key="correction.at">
            <p class="text-muted text-xs tabular-nums">
              {{ header(correction) }}
            </p>
            <ul class="text-default mt-1 space-y-0.5">
              <li v-for="change in correction.members" :key="change.memberId">
                {{ memberLine(change) }}
              </li>
              <li
                v-for="guest in correction.guestsAdded"
                :key="guestKey(guest)"
              >
                {{
                  t("session.headcount.history.guestAdded", {
                    name: guest.name,
                  })
                }}
              </li>
              <li
                v-for="guest in correction.guestsRemoved"
                :key="guestKey(guest)"
              >
                {{
                  t("session.headcount.history.guestRemoved", {
                    name: guest.name,
                  })
                }}
              </li>
              <li v-if="correction.note">
                {{
                  t("session.headcount.history.note", {
                    from: correction.note.from ?? "—",
                    to: correction.note.to ?? "—",
                  })
                }}
              </li>
              <li v-if="correction.figures" class="tabular-nums">
                {{
                  t("session.headcount.history.figures", {
                    from: figuresText(correction.figures.from),
                    to: figuresText(correction.figures.to),
                  })
                }}
              </li>
            </ul>
          </li>
        </ol>
        <template v-if="history.untracked">
          <p class="text-muted">
            {{
              corrections.length > 0
                ? t("session.headcount.history.untrackedBefore")
                : t("session.headcount.history.untracked")
            }}
          </p>
          <p
            v-if="corrections.length === 0 && current"
            class="text-muted text-xs tabular-nums"
          >
            {{ figuresText(current) }}
            <template v-if="current.note"> · {{ current.note }}</template>
          </p>
        </template>
        <p v-else-if="corrections.length === 0" class="text-muted">
          {{ t("session.headcount.history.empty") }}
        </p>
        <p v-if="!history.untracked" class="text-muted text-xs tabular-nums">
          {{ originalLine }}
        </p>
      </div>
    </template>
  </UModal>
</template>
